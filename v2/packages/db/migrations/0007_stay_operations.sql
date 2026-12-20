-- Individual actual stays, retained capacity, immutable history and cleaning sources.
ALTER TABLE room_stay DROP CONSTRAINT room_stay_status_check;
ALTER TABLE room_stay ADD CONSTRAINT room_stay_status_check CHECK(status IN ('RESERVED','IN_HOUSE','CHECKED_OUT','CANCELLED','UNUSED','REPLACED','MOVED','NO_SHOW'));
ALTER TABLE room_stay ADD COLUMN original_during daterange, ADD COLUMN empty_on date,
  ADD COLUMN capacity_retained boolean NOT NULL DEFAULT false, ADD COLUMN capacity_retention_event_id uuid;
ALTER TABLE room_stay_occupant ADD COLUMN original_during daterange, ADD COLUMN empty_on date,
  ADD COLUMN release_kind text CHECK(release_kind IN ('CANCELLED','UNUSED','REPLACED','MOVED','CHECKED_OUT','NO_SHOW')),
  ADD COLUMN release_reason text CHECK(length(btrim(release_reason)) BETWEEN 1 AND 500),
  ADD COLUMN previous_occupant_id uuid REFERENCES room_stay_occupant(id);
UPDATE room_stay SET original_during=during WHERE NOT isempty(during);
UPDATE room_stay_occupant SET original_during=during WHERE NOT isempty(during);
-- An old empty range has no recoverable bound. Use actual evidence only, never fabricate a night.
UPDATE room_stay SET empty_on=(coalesce(actual_check_out_at,actual_check_in_at) AT TIME ZONE 'Asia/Shanghai')::date WHERE isempty(during);
UPDATE room_stay_occupant SET empty_on=(coalesce(actual_check_out_at,actual_check_in_at) AT TIME ZONE 'Asia/Shanghai')::date WHERE isempty(during);
ALTER TABLE room_stay ADD CONSTRAINT stay_original_finite CHECK(original_during IS NULL OR finite_stay_range(original_during));
ALTER TABLE room_stay_occupant ADD CONSTRAINT occupant_original_finite CHECK(original_during IS NULL OR finite_stay_range(original_during));
-- Legacy unanchored empty rows remain explicitly unknown; every new/write row is guarded below.
CREATE FUNCTION preserve_stay_dates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.original_during IS NULL AND NOT isempty(NEW.during) THEN NEW.original_during:=NEW.during; END IF;
  ELSIF NEW.original_during IS DISTINCT FROM OLD.original_during THEN
    RAISE EXCEPTION 'ORIGINAL_PLAN_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF isempty(NEW.during) THEN
    NEW.empty_on:=coalesce(NEW.empty_on,(coalesce(NEW.actual_check_out_at,NEW.actual_check_in_at) AT TIME ZONE 'Asia/Shanghai')::date);
    IF NEW.empty_on IS NULL OR NOT isfinite(NEW.empty_on) THEN RAISE EXCEPTION 'EMPTY_DATE_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.empty_on IS NOT NULL THEN RAISE EXCEPTION 'EMPTY_DATE_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stay_dates BEFORE INSERT OR UPDATE ON room_stay FOR EACH ROW EXECUTE FUNCTION preserve_stay_dates();
CREATE TRIGGER occupant_dates BEFORE INSERT OR UPDATE ON room_stay_occupant FOR EACH ROW EXECUTE FUNCTION preserve_stay_dates();
ALTER TABLE room_stay_occupant ADD CONSTRAINT occupant_event_identity UNIQUE(id,room_stay_id);
ALTER TABLE stay_event ADD COLUMN occupant_id uuid;
ALTER TABLE stay_event ADD CONSTRAINT stay_event_occupant_fk FOREIGN KEY(occupant_id,room_stay_id) REFERENCES room_stay_occupant(id,room_stay_id);
ALTER TABLE stay_event ADD CONSTRAINT stay_event_identity UNIQUE(id,room_stay_id);
ALTER TABLE room_stay ADD CONSTRAINT capacity_event_fk FOREIGN KEY(capacity_retention_event_id,id) REFERENCES stay_event(id,room_stay_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX occupant_previous_idx ON room_stay_occupant(previous_occupant_id) WHERE previous_occupant_id IS NOT NULL;
CREATE INDEX stay_previous_idx ON room_stay(previous_stay_id) WHERE previous_stay_id IS NOT NULL;

ALTER TABLE key_card ADD COLUMN return_required_at timestamptz,
  ADD COLUMN return_reason text CHECK(return_reason IN ('CHECKOUT','EXTEND','MOVE')),
  ADD COLUMN replaces_card_id uuid REFERENCES key_card(id),
  ADD CONSTRAINT card_return_reason_pair CHECK((return_required_at IS NULL)=(return_reason IS NULL));
CREATE INDEX key_card_pending_return_idx ON key_card(return_required_at,id) WHERE state IN ('ISSUED','LOST') AND return_required_at IS NOT NULL;
CREATE FUNCTION preserve_card_facts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.valid,NEW.issue_kind,NEW.source,NEW.serial,NEW.issued_by,NEW.issued_at,NEW.lock_code_snapshot,NEW.replaces_card_id)
    IS DISTINCT FROM (OLD.valid,OLD.issue_kind,OLD.source,OLD.serial,OLD.issued_by,OLD.issued_at,OLD.lock_code_snapshot,OLD.replaces_card_id) THEN
    RAISE EXCEPTION 'CARD_FACT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF OLD.state IN ('RETURNED','REVOKED') AND NEW.state<>OLD.state THEN RAISE EXCEPTION 'CARD_TERMINAL_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER card_facts BEFORE UPDATE ON key_card FOR EACH ROW EXECUTE FUNCTION preserve_card_facts();

CREATE TABLE task (
  id uuid PRIMARY KEY, room_id uuid NOT NULL REFERENCES room(id), type text NOT NULL CHECK(type='CLEANING'),
  status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IN_PROGRESS','DONE','CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK(version>0), created_by uuid REFERENCES staff(id), created_at timestamptz NOT NULL DEFAULT now(),
  completed_by uuid REFERENCES staff(id), completed_at timestamptz,
  CHECK((status='DONE')=(completed_at IS NOT NULL)), CHECK(completed_at IS NOT NULL OR completed_by IS NULL)
);
CREATE UNIQUE INDEX task_one_open_cleaning_idx ON task(room_id) WHERE type='CLEANING' AND status IN ('PENDING','IN_PROGRESS');
CREATE TABLE task_source (
  id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES task(id), stay_event_id uuid NOT NULL UNIQUE,
  room_stay_id uuid NOT NULL REFERENCES room_stay(id), occupant_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(stay_event_id,room_stay_id) REFERENCES stay_event(id,room_stay_id),
  FOREIGN KEY(occupant_id,room_stay_id) REFERENCES room_stay_occupant(id,room_stay_id)
);
CREATE TRIGGER task_source_append_only BEFORE UPDATE OR DELETE ON task_source FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER task_source_no_truncate BEFORE TRUNCATE ON task_source FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE FUNCTION preserve_task_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TASK_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status IN ('IN_PROGRESS','DONE') AND EXISTS(SELECT 1 FROM room_stay WHERE room_id=NEW.room_id AND status='IN_HOUSE') THEN
      RAISE EXCEPTION 'CLEANING_ROOM_OCCUPIED' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.room_id,NEW.type,NEW.created_by,NEW.created_at) IS DISTINCT FROM (OLD.room_id,OLD.type,OLD.created_by,OLD.created_at) THEN
    RAISE EXCEPTION 'TASK_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN ('DONE','CANCELLED') AND (NEW.status,NEW.completed_at,NEW.completed_by) IS DISTINCT FROM (OLD.status,OLD.completed_at,OLD.completed_by) THEN
    RAISE EXCEPTION 'TASK_TERMINAL_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('IN_PROGRESS','DONE') AND NEW.status<>OLD.status AND EXISTS(SELECT 1 FROM room_stay WHERE room_id=NEW.room_id AND status='IN_HOUSE') THEN
    RAISE EXCEPTION 'CLEANING_ROOM_OCCUPIED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_identity BEFORE INSERT OR UPDATE OR DELETE ON task FOR EACH ROW EXECUTE FUNCTION preserve_task_identity();

CREATE TABLE stay_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), version integer NOT NULL DEFAULT 1 CHECK(version>0),
  no_show_enabled boolean NOT NULL DEFAULT true, no_show_local_time time NOT NULL DEFAULT '22:00',
  overdue_auto_checkout_enabled boolean NOT NULL DEFAULT false, card_expiry_local_time time,
  updated_by uuid REFERENCES staff(id), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(no_show_local_time<'24:00'), CHECK(card_expiry_local_time IS NULL OR card_expiry_local_time<'24:00')
);
INSERT INTO stay_settings(singleton) VALUES(true);
CREATE TABLE stay_rule_execution (
  id uuid PRIMARY KEY, rule text NOT NULL CHECK(rule IN ('NO_SHOW','OVERDUE')),
  subject_kind text NOT NULL CHECK(subject_kind IN ('STAY','OCCUPANT')), subject_id uuid NOT NULL,
  business_date date NOT NULL CHECK(isfinite(business_date)), settings_version integer NOT NULL CHECK(settings_version>0),
  outcome text NOT NULL CHECK(outcome IN ('APPLIED','NOTIFIED','BLOCKED')), event_id uuid REFERENCES stay_event(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(rule,subject_kind,subject_id,business_date,outcome)
);
CREATE TRIGGER stay_rule_append_only BEFORE UPDATE OR DELETE ON stay_rule_execution FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER stay_rule_no_truncate BEFORE TRUNCATE ON stay_rule_execution FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();

CREATE FUNCTION occupancy_validate_m3(target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id WHERE s.room_id=target AND s.capacity_retained AND (
    r.mode<>'PERSON' OR r.status<>'ACTIVE' OR NOT s.exclusive OR s.status<>'RESERVED'
    OR EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id AND active)
    OR NOT EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id AND NOT active AND actual_check_in_at IS NOT NULL AND actual_check_out_at IS NOT NULL AND release_kind='CHECKED_OUT')
    OR NOT EXISTS(SELECT 1 FROM stay_event WHERE id=s.capacity_retention_event_id AND room_stay_id=s.id AND type='CAPACITY_RETAINED' AND actor_id IS NOT NULL))) THEN
    RAISE EXCEPTION 'CAPACITY_RETENTION_INVALID' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id WHERE s.room_id=target AND r.mode='PERSON' AND (
    (s.status='IN_HOUSE') IS DISTINCT FROM EXISTS(SELECT 1 FROM room_stay_occupant o WHERE o.room_stay_id=s.id AND o.active AND o.actual_check_in_at IS NOT NULL AND o.actual_check_out_at IS NULL)))
    OR EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_id=target AND ((active AND actual_check_out_at IS NOT NULL)
      OR (NOT active AND actual_check_in_at IS NOT NULL AND actual_check_out_at IS NULL AND release_kind IS DISTINCT FROM 'UNUSED'))) THEN
    RAISE EXCEPTION 'ACTUAL_STAY_STATE_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN room_stay p ON p.id=s.previous_stay_id
    WHERE (s.room_id=target OR p.room_id=target) AND (s.id=p.id OR s.reservation_id<>p.reservation_id OR p.status='UNUSED')) THEN
    RAISE EXCEPTION 'STAY_PREDECESSOR_INVALID' USING ERRCODE='23514';
  END IF;
  IF EXISTS(WITH RECURSIVE chain AS (
    SELECT id,previous_stay_id,ARRAY[id] path,false cycle FROM room_stay WHERE room_id=target
    UNION ALL SELECT p.id,p.previous_stay_id,c.path||p.id,p.id=ANY(c.path) FROM chain c JOIN room_stay p ON p.id=c.previous_stay_id WHERE NOT c.cycle
  ) SELECT 1 FROM chain WHERE cycle) THEN RAISE EXCEPTION 'STAY_PREDECESSOR_INVALID' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay_occupant p ON p.id=o.previous_occupant_id
    JOIN room_stay s ON s.id=o.room_stay_id WHERE (o.room_id=target OR p.room_id=target) AND (
      o.id=p.id OR (o.reservation_id,o.member_id,o.person_id) IS DISTINCT FROM (p.reservation_id,p.member_id,p.person_id)
      OR s.previous_stay_id IS DISTINCT FROM p.room_stay_id OR p.active OR p.release_kind IS DISTINCT FROM 'MOVED'
      OR p.actual_check_out_at IS NULL OR o.actual_check_in_at IS NULL OR o.actual_check_in_at<p.actual_check_out_at)) THEN
    RAISE EXCEPTION 'OCCUPANT_PREDECESSOR_INVALID' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id
    WHERE o.room_id=target AND (o.release_kind='MOVED' AND (o.active OR o.actual_check_out_at IS NULL)
      OR (s.status='UNUSED' AND EXISTS(SELECT 1 FROM room_stay_occupant n WHERE n.previous_occupant_id=o.id)))) THEN
    RAISE EXCEPTION 'MOVED_HISTORY_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM key_card k JOIN key_card p ON p.id=k.replaces_card_id WHERE (k.room_id=target OR p.room_id=target)
    AND (k.id=p.id OR k.room_stay_id<>p.room_stay_id OR k.issued_at<p.issued_at)) THEN
    RAISE EXCEPTION 'CARD_PREDECESSOR_INVALID' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM task_source q JOIN task t ON t.id=q.task_id JOIN stay_event e ON e.id=q.stay_event_id
    JOIN room_stay s ON s.id=q.room_stay_id LEFT JOIN room_stay_occupant o ON o.id=q.occupant_id
    JOIN reservation r ON r.id=s.reservation_id WHERE (s.room_id=target OR t.room_id=target) AND (
      s.room_id<>t.room_id OR e.occupant_id IS DISTINCT FROM q.occupant_id OR e.type NOT IN ('CHECKED_OUT','MOVED')
      OR (q.occupant_id IS NULL AND (r.mode<>'ROOM_BLOCK' OR s.actual_check_out_at IS NULL))
      OR (q.occupant_id IS NOT NULL AND o.actual_check_out_at IS NULL))) THEN
    RAISE EXCEPTION 'TASK_SOURCE_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM task t WHERE t.room_id=target AND t.status='IN_PROGRESS' AND EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND status='IN_HOUSE')) THEN
    RAISE EXCEPTION 'CLEANING_ROOM_OCCUPIED' USING ERRCODE='23514';
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION occupancy_validate_room(target uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE current_room room%ROWTYPE; policy text;
BEGIN
  SELECT * INTO current_room FROM room WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(current_room.gender_policy,gender_policy) INTO policy FROM room_type WHERE id=current_room.room_type_id;
  IF EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND active) THEN
    IF current_room.kind<>'GUEST' OR current_room.archived_at IS NOT NULL OR EXISTS(
      SELECT 1 FROM building b JOIN floor f ON f.building_id=b.id WHERE f.id=current_room.floor_id AND (b.archived_at IS NOT NULL OR f.archived_at IS NOT NULL)
    ) OR EXISTS(SELECT 1 FROM room_type WHERE id=current_room.room_type_id AND archived_at IS NOT NULL) THEN
      RAISE EXCEPTION 'ROOM_NOT_LODGING' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND active AND policy<>'ANY' AND gender_key<>policy) THEN
      RAISE EXCEPTION 'ROOM_GENDER_CONFLICT' USING ERRCODE='23514';
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id
    WHERE s.room_id=target AND ((r.mode='ROOM_BLOCK' AND (NOT s.exclusive OR EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id)))
      OR (s.active AND (NOT s.during <@ r.during OR r.status='CANCELLED' OR (r.status='PARTIALLY_CANCELLED' AND s.status='RESERVED'))))) THEN
    RAISE EXCEPTION 'STAY_RESERVATION_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN room_closure c ON c.room_id=s.room_id AND c.active
    WHERE s.room_id=target AND s.active AND s.during && c.during) THEN
    RAISE EXCEPTION 'ROOM_CLOSURE_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bed_hold h JOIN room_stay s ON s.id=h.room_stay_id WHERE h.room_id=target AND h.active AND NOT s.active)
    OR EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id WHERE o.room_id=target AND o.active AND NOT s.active)
    OR EXISTS(SELECT 1 FROM person_hold h JOIN room_stay_occupant o ON o.id=h.occupant_id WHERE o.room_id=target AND h.active AND NOT o.active) THEN
    RAISE EXCEPTION 'HOLD_STATE_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bed_hold h JOIN bed b ON b.id=h.bed_id WHERE h.room_id=target AND h.active AND NOT b.active)
    OR EXISTS(SELECT 1 FROM room_stay_occupant o JOIN bed b ON b.id=o.bed_id WHERE o.room_id=target AND o.active AND NOT b.active) THEN
    RAISE EXCEPTION 'INACTIVE_BED_HELD' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s WHERE s.room_id=target AND s.active AND s.exclusive AND (
    EXISTS(SELECT 1 FROM bed b WHERE b.room_id=target AND b.active AND NOT EXISTS(
      SELECT 1 FROM bed_hold h WHERE h.room_stay_id=s.id AND h.bed_id=b.id AND h.active AND h.during=s.during AND h.occupant_id IS NULL))
    OR EXISTS(SELECT 1 FROM bed_hold h WHERE h.room_stay_id=s.id AND h.active AND (h.during<>s.during OR h.occupant_id IS NOT NULL)))) THEN
    RAISE EXCEPTION 'EXCLUSIVE_BED_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id WHERE s.room_id=target AND s.active AND r.mode='PERSON' AND NOT s.capacity_retained
    AND NOT EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id AND active)) THEN
    RAISE EXCEPTION 'PERSON_STAY_REQUIRES_OCCUPANT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id
    JOIN reservation_member m ON m.id=o.member_id JOIN reservation r ON r.id=s.reservation_id JOIN person p ON p.id=o.person_id
    WHERE o.room_id=target AND (r.mode<>'PERSON' OR (o.active AND (m.status<>'ACTIVE' OR p.archived_at IS NOT NULL
      OR m.gender_snapshot IS DISTINCT FROM s.gender_key OR NOT o.during <@ s.during OR NOT o.during <@ m.during)))) THEN
    RAISE EXCEPTION 'OCCUPANT_MEMBERSHIP_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o WHERE o.room_id=target AND o.active AND NOT EXISTS(
      SELECT 1 FROM person_hold h WHERE h.occupant_id=o.id AND h.active AND h.during=o.during))
    OR EXISTS(SELECT 1 FROM person_hold h JOIN room_stay_occupant o ON o.id=h.occupant_id WHERE o.room_id=target AND h.active AND h.during<>o.during) THEN
    RAISE EXCEPTION 'PERSON_HOLD_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id WHERE o.room_id=target AND o.active AND NOT s.exclusive
    AND NOT EXISTS(SELECT 1 FROM bed_hold h WHERE h.occupant_id=o.id AND h.active AND h.during=o.during))
    OR EXISTS(SELECT 1 FROM bed_hold h JOIN room_stay s ON s.id=h.room_stay_id LEFT JOIN room_stay_occupant o ON o.id=h.occupant_id
      WHERE h.room_id=target AND h.active AND NOT s.exclusive AND (o.id IS NULL OR NOT o.active OR h.during<>o.during)) THEN
    RAISE EXCEPTION 'SHARED_BED_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay a JOIN room_stay b ON b.room_id=a.room_id AND b.id>a.id
    WHERE a.room_id=target AND a.status='IN_HOUSE' AND b.status='IN_HOUSE'
      AND (a.exclusive OR b.exclusive OR a.gender_key<>b.gender_key)) THEN
    RAISE EXCEPTION 'ACTUAL_ROOM_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN key_card k ON k.room_stay_id=s.id
    WHERE s.room_id=target AND s.status IN ('CANCELLED','UNUSED','REPLACED','MOVED','NO_SHOW') AND k.state IN ('ISSUED','LOST')) THEN
    RAISE EXCEPTION 'CARD_RETURN_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM occupancy_validate_m3(target);
END;
$$;
CREATE OR REPLACE FUNCTION occupancy_rooms(table_name text, before_row jsonb, after_row jsonb) RETURNS SETOF uuid LANGUAGE plpgsql AS $$
DECLARE ids uuid[];
BEGIN
  IF table_name IN ('room','building','floor','room_type','reservation','reservation_member','person') THEN
    ids := ARRAY[(before_row->>'id')::uuid,(after_row->>'id')::uuid];
  END IF;
  IF table_name='room' THEN RETURN QUERY SELECT DISTINCT unnest(ids);
  ELSIF table_name IN ('bed','room_closure','room_stay','room_stay_occupant','bed_hold','key_card') THEN
    RETURN QUERY SELECT DISTINCT unnest(ARRAY[(before_row->>'room_id')::uuid,(after_row->>'room_id')::uuid]);
  ELSIF table_name='task' THEN RETURN QUERY SELECT DISTINCT unnest(ARRAY[(before_row->>'room_id')::uuid,(after_row->>'room_id')::uuid]);
  ELSIF table_name='task_source' THEN RETURN QUERY SELECT room_id FROM task WHERE id=ANY(ARRAY[(before_row->>'task_id')::uuid,(after_row->>'task_id')::uuid]) UNION SELECT room_id FROM room_stay WHERE id=ANY(ARRAY[(before_row->>'room_stay_id')::uuid,(after_row->>'room_stay_id')::uuid]);
  ELSIF table_name='person_hold' THEN
    RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE id=ANY(ARRAY[(before_row->>'occupant_id')::uuid,(after_row->>'occupant_id')::uuid]);
  ELSIF table_name='reservation' THEN RETURN QUERY SELECT room_id FROM room_stay WHERE reservation_id=ANY(ids);
  ELSIF table_name='reservation_member' THEN RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE member_id=ANY(ids);
  ELSIF table_name='person' THEN RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE person_id=ANY(ids);
  ELSIF table_name='building' THEN RETURN QUERY SELECT id FROM room WHERE building_id=ANY(ids);
  ELSIF table_name='floor' THEN RETURN QUERY SELECT id FROM room WHERE floor_id=ANY(ids);
  ELSIF table_name='room_type' THEN RETURN QUERY SELECT id FROM room WHERE room_type_id=ANY(ids);
  END IF;
END;
$$;

CREATE TRIGGER occupancy_touch BEFORE INSERT OR UPDATE OR DELETE ON task FOR EACH ROW EXECUTE FUNCTION occupancy_touch_rooms();
CREATE CONSTRAINT TRIGGER occupancy_integrity AFTER INSERT OR UPDATE OR DELETE ON task DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION occupancy_check_consistency();
CREATE TRIGGER occupancy_touch BEFORE INSERT OR UPDATE OR DELETE ON task_source FOR EACH ROW EXECUTE FUNCTION occupancy_touch_rooms();
CREATE CONSTRAINT TRIGGER occupancy_integrity AFTER INSERT OR UPDATE OR DELETE ON task_source DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION occupancy_check_consistency();
CREATE FUNCTION preserve_occupant_progress() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.previous_occupant_id IS DISTINCT FROM OLD.previous_occupant_id THEN RAISE EXCEPTION 'OCCUPANT_PREDECESSOR_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.release_kind='MOVED' AND NEW.release_kind IS DISTINCT FROM OLD.release_kind THEN RAISE EXCEPTION 'MOVED_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER occupant_progress BEFORE UPDATE ON room_stay_occupant FOR EACH ROW EXECUTE FUNCTION preserve_occupant_progress();
CREATE FUNCTION validate_stay_rule_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.subject_kind='STAY' AND NOT EXISTS(SELECT 1 FROM room_stay WHERE id=NEW.subject_id))
    OR (NEW.subject_kind='OCCUPANT' AND NOT EXISTS(SELECT 1 FROM room_stay_occupant WHERE id=NEW.subject_id)) THEN
    RAISE EXCEPTION 'RULE_SUBJECT_REQUIRED' USING ERRCODE='23503';
  END IF;
  IF NEW.event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stay_event e WHERE e.id=NEW.event_id AND (
    (NEW.subject_kind='STAY' AND e.room_stay_id=NEW.subject_id) OR (NEW.subject_kind='OCCUPANT' AND e.occupant_id=NEW.subject_id))) THEN
    RAISE EXCEPTION 'RULE_EVENT_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rule_target BEFORE INSERT ON stay_rule_execution FOR EACH ROW EXECUTE FUNCTION validate_stay_rule_target();

CREATE FUNCTION preserve_moved_stay() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='MOVED' AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'MOVED_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stay_progress BEFORE UPDATE ON room_stay FOR EACH ROW EXECUTE FUNCTION preserve_moved_stay();
