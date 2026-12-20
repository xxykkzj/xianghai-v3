-- Target preparation is independent of accommodation until the atomic move commits.
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='device_command'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%kind%ISSUE%room_stay_id%' LOOP
  EXECUTE format('ALTER TABLE device_command DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE device_command ADD CONSTRAINT device_issue_target CHECK(kind!='ISSUE' OR room_stay_id IS NOT NULL OR coalesce(context=jsonb_build_object('kind','MOVE','preparationId',context->>'preparationId') AND context->>'preparationId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false));
CREATE TABLE device_move_preparation (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES staff(id), desk_id uuid NOT NULL REFERENCES device_desk(id), reservation_id uuid NOT NULL REFERENCES reservation(id),
 source_stay_id uuid NOT NULL REFERENCES room_stay(id), source_room_id uuid NOT NULL REFERENCES room(id), target_room_id uuid NOT NULL REFERENCES room(id), target_stay_id uuid NOT NULL UNIQUE,
 move jsonb NOT NULL CHECK(jsonb_typeof(move)='object'), move_hash text NOT NULL CHECK(move_hash ~ '^[0-9a-f]{64}$'), during daterange NOT NULL CHECK(NOT isempty(during)),
 lock_code text NOT NULL, expiry_local_time text NOT NULL CHECK(expiry_local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'), created_at timestamptz NOT NULL DEFAULT now(), consumed_at timestamptz,
 CHECK(source_room_id<>target_room_id AND source_stay_id<>target_stay_id), CHECK(isfinite(created_at) AND (consumed_at IS NULL OR isfinite(consumed_at)))
);
CREATE TABLE device_move_command (command_id uuid PRIMARY KEY REFERENCES device_command(id), preparation_id uuid NOT NULL REFERENCES device_move_preparation(id));
CREATE INDEX device_move_command_preparation ON device_move_command(preparation_id);
CREATE TABLE device_move_card (
 id uuid PRIMARY KEY, preparation_id uuid NOT NULL REFERENCES device_move_preparation(id), command_id uuid NOT NULL REFERENCES device_move_command(command_id),
 chip_serial text NOT NULL CHECK(length(chip_serial) BETWEEN 1 AND 200), valid tstzrange NOT NULL CHECK(NOT isempty(valid) AND NOT lower_inf(valid) AND NOT upper_inf(valid) AND lower_inc(valid) AND NOT upper_inc(valid)),
 observed_at timestamptz NOT NULL CHECK(isfinite(observed_at)), read_command_id uuid REFERENCES device_command_result(command_id), key_card_id uuid REFERENCES key_card(id), UNIQUE(preparation_id,chip_serial)
);
CREATE TABLE device_move_card_fact (card_id uuid NOT NULL REFERENCES device_move_card(id), command_id uuid NOT NULL, ordinal integer NOT NULL,
 PRIMARY KEY(command_id,ordinal), FOREIGN KEY(command_id,ordinal) REFERENCES device_command_card(command_id,ordinal));
CREATE TABLE device_move_reconciliation (
 id uuid PRIMARY KEY, preparation_id uuid NOT NULL REFERENCES device_move_preparation(id), command_id uuid NOT NULL REFERENCES device_move_command(command_id), read_command_id uuid NOT NULL,
 decision text NOT NULL CHECK(decision IN ('REGISTER_CARD','ALLOW_REISSUE')), card_id uuid REFERENCES device_move_card(id), request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'), reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 confirmed_count integer NOT NULL CHECK(confirmed_count BETWEEN 0 AND 100), unverified_count integer NOT NULL CHECK(unverified_count BETWEEN 0 AND 100), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((decision='REGISTER_CARD')=(card_id IS NOT NULL)), FOREIGN KEY(read_command_id,command_id) REFERENCES device_command_read_reconciliation(read_command_id,command_id), UNIQUE(read_command_id,decision)
);
CREATE UNIQUE INDEX device_move_one_allow ON device_move_reconciliation(command_id) WHERE decision='ALLOW_REISSUE';
CREATE FUNCTION preserve_device_move_fact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'DEVICE_MOVE_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='device_move_preparation' THEN
  IF (to_jsonb(NEW)-'consumed_at') IS DISTINCT FROM (to_jsonb(OLD)-'consumed_at') OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN RAISE EXCEPTION 'DEVICE_MOVE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSE
  IF (to_jsonb(NEW)-'key_card_id') IS DISTINCT FROM (to_jsonb(OLD)-'key_card_id') OR (OLD.key_card_id IS NOT NULL AND NEW.key_card_id IS DISTINCT FROM OLD.key_card_id) THEN RAISE EXCEPTION 'DEVICE_MOVE_CARD_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER device_move_preparation_history BEFORE UPDATE OR DELETE ON device_move_preparation FOR EACH ROW EXECUTE FUNCTION preserve_device_move_fact();
CREATE TRIGGER device_move_card_history BEFORE UPDATE OR DELETE ON device_move_card FOR EACH ROW EXECUTE FUNCTION preserve_device_move_fact();
DO $$ DECLARE n text; BEGIN
 FOREACH n IN ARRAY ARRAY['device_move_preparation','device_move_card','device_move_command','device_move_card_fact','device_move_reconciliation'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation()',n||'_no_truncate',n);
 END LOOP;
 FOREACH n IN ARRAY ARRAY['device_move_command','device_move_card_fact','device_move_reconciliation'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation()',n||'_history',n);
 END LOOP;
END $$;

-- Moving retains old physical cards only as explicitly pending return, backed by a real successor stay.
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
    WHERE s.room_id=target AND s.status IN ('CANCELLED','UNUSED','REPLACED','MOVED','NO_SHOW') AND k.state IN ('ISSUED','LOST')
      AND NOT (s.status='MOVED' AND k.return_required_at IS NOT NULL AND k.return_reason='MOVE'
        AND EXISTS(SELECT 1 FROM room_stay successor WHERE successor.previous_stay_id=s.id AND successor.reservation_id=s.reservation_id AND successor.actual_check_in_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'CARD_RETURN_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM occupancy_validate_m3(target);
END;
$$;
