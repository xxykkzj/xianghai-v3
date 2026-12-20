-- Task lifecycle, append-only departure sources and real maintenance admission.
ALTER TABLE task DROP CONSTRAINT task_type_check;
ALTER TABLE task ADD CONSTRAINT task_type_check CHECK(type IN ('CLEANING','MAINTENANCE','INSPECTION'));
ALTER TABLE task ADD COLUMN description text NOT NULL DEFAULT '' CHECK(length(description)<=300),
 ADD COLUMN assignee_id uuid REFERENCES staff(id), ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN closure_id uuid UNIQUE REFERENCES room_closure(id), ADD COLUMN blocking_from timestamptz,
 ADD COLUMN blocking_released_at timestamptz;
ALTER TABLE task ADD CONSTRAINT task_completed_actor CHECK(status<>'DONE' OR completed_by IS NOT NULL) NOT VALID;
ALTER TABLE task ADD CONSTRAINT task_maintenance_pair CHECK(
 (closure_id IS NULL AND blocking_from IS NULL AND blocking_released_at IS NULL)
 OR (type='MAINTENANCE' AND closure_id IS NOT NULL AND blocking_from IS NOT NULL));
CREATE INDEX task_list_idx ON task(status,type,created_at,id);
CREATE INDEX task_assignee_idx ON task(assignee_id,status) WHERE assignee_id IS NOT NULL;
CREATE INDEX task_maintenance_block_idx ON task(room_id,blocking_from) WHERE closure_id IS NOT NULL;

CREATE OR REPLACE FUNCTION preserve_task_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked room_closure%ROWTYPE; expected_from timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TASK_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NEW.id,NEW.room_id,NEW.type,NEW.created_by,NEW.created_at,NEW.closure_id,NEW.blocking_from)
   IS DISTINCT FROM (OLD.id,OLD.room_id,OLD.type,OLD.created_by,OLD.created_at,OLD.closure_id,OLD.blocking_from) THEN
   RAISE EXCEPTION 'TASK_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('DONE','CANCELLED') AND NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'TASK_TERMINAL_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 IF NEW.status='CANCELLED' AND (NEW.type='CLEANING' OR NEW.closure_id IS NOT NULL) THEN
   RAISE EXCEPTION 'TASK_CANCEL_FORBIDDEN' USING ERRCODE='23514';
 END IF;
 IF NEW.type='CLEANING' AND NEW.status IN ('IN_PROGRESS','DONE') AND (TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status)
   AND EXISTS(SELECT 1 FROM room_stay WHERE room_id=NEW.room_id AND status='IN_HOUSE') THEN
   RAISE EXCEPTION 'CLEANING_ROOM_OCCUPIED' USING ERRCODE='23514';
 END IF;
 IF NEW.closure_id IS NOT NULL THEN
   SELECT * INTO linked FROM room_closure WHERE id=NEW.closure_id;
   IF NOT FOUND OR linked.room_id<>NEW.room_id OR linked.type<>'MAINTENANCE' OR NEW.type<>'MAINTENANCE' THEN
     RAISE EXCEPTION 'TASK_CLOSURE_LINKED' USING ERRCODE='23514';
   END IF;
   expected_from:=greatest(NEW.created_at,lower(linked.during)::timestamp AT TIME ZONE 'Asia/Shanghai');
   IF TG_OP='INSERT' THEN
     IF NEW.blocking_from IS NULL THEN NEW.blocking_from:=expected_from; END IF;
     IF NEW.blocking_from<>expected_from THEN RAISE EXCEPTION 'TASK_BLOCKER_INVALID' USING ERRCODE='23514'; END IF;
     -- A future scheduled repair must not reinterpret every currently open stay as infinite.
     -- A repair becoming effective now cannot be inserted underneath real current occupants.
     IF NEW.blocking_from<=statement_timestamp() AND (NEW.blocking_released_at IS NULL OR NEW.blocking_released_at>statement_timestamp()) AND (
       EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id WHERE s.room_id=NEW.room_id AND r.mode='ROOM_BLOCK'
         AND s.status<>'UNUSED' AND s.actual_check_in_at<=statement_timestamp() AND s.actual_check_out_at IS NULL)
       OR EXISTS(SELECT 1 FROM room_stay_occupant o WHERE o.room_id=NEW.room_id AND o.release_kind IS DISTINCT FROM 'UNUSED'
         AND o.actual_check_in_at<=statement_timestamp() AND o.actual_check_out_at IS NULL)) THEN
       RAISE EXCEPTION 'TASK_ROOM_OCCUPIED' USING ERRCODE='23514';
     END IF;
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE FUNCTION housekeeping_source_added() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target task%ROWTYPE;
BEGIN
 SELECT * INTO target FROM task WHERE id=NEW.task_id FOR UPDATE;
 IF target.type<>'CLEANING' OR target.status NOT IN ('PENDING','IN_PROGRESS') THEN
   RAISE EXCEPTION 'TASK_SOURCE_CLOSED' USING ERRCODE='23514';
 END IF;
 UPDATE task SET version=version+1,updated_at=now() WHERE id=NEW.task_id;
 RETURN NULL;
END;
$$;
CREATE TRIGGER housekeeping_source_version AFTER INSERT ON task_source FOR EACH ROW EXECUTE FUNCTION housekeeping_source_added();
CREATE FUNCTION preserve_maintenance_closure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM task WHERE closure_id=OLD.id) THEN
   IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TASK_CLOSURE_LINKED' USING ERRCODE='23514'; END IF;
   IF (NEW.id,NEW.room_id,NEW.during,NEW.type) IS DISTINCT FROM (OLD.id,OLD.room_id,OLD.during,OLD.type) THEN
     RAISE EXCEPTION 'TASK_CLOSURE_LINKED' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER housekeeping_closure_identity BEFORE UPDATE OR DELETE ON room_closure FOR EACH ROW EXECUTE FUNCTION preserve_maintenance_closure();
CREATE FUNCTION occupancy_validate_housekeeping(target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM task t JOIN room_closure c ON c.id=t.closure_id WHERE t.room_id=target AND (
   t.type<>'MAINTENANCE' OR c.room_id<>t.room_id OR c.type<>'MAINTENANCE'
   OR t.blocking_from IS DISTINCT FROM greatest(t.created_at,lower(c.during)::timestamp AT TIME ZONE 'Asia/Shanghai')
   OR (t.status='DONE' AND (c.active OR t.blocking_released_at IS DISTINCT FROM t.completed_at OR t.completed_at<t.created_at))
   OR (t.status<>'DONE' AND (NOT c.active OR t.blocking_released_at IS NOT NULL)))) THEN
   RAISE EXCEPTION 'TASK_CLOSURE_LINKED' USING ERRCODE='23514';
 END IF;
 -- Check actual admission points, not an invented infinity for actual_out=NULL. Retained
 -- completed repair facts also guard a later historical backfill, including PERSON children.
 IF EXISTS(SELECT 1 FROM task t JOIN room_stay s ON s.room_id=t.room_id JOIN reservation r ON r.id=s.reservation_id
   WHERE t.room_id=target AND t.closure_id IS NOT NULL AND r.mode='ROOM_BLOCK' AND s.status<>'UNUSED'
     AND s.actual_check_in_at>=t.blocking_from AND (t.blocking_released_at IS NULL OR s.actual_check_in_at<t.blocking_released_at))
   OR EXISTS(SELECT 1 FROM task t JOIN room_stay_occupant o ON o.room_id=t.room_id
   WHERE t.room_id=target AND t.closure_id IS NOT NULL AND o.release_kind IS DISTINCT FROM 'UNUSED'
     AND o.actual_check_in_at>=t.blocking_from AND (t.blocking_released_at IS NULL OR o.actual_check_in_at<t.blocking_released_at)) THEN
   RAISE EXCEPTION 'TASK_MAINTENANCE_BLOCKED' USING ERRCODE='23514';
 END IF;
END;
$$;

CREATE OR REPLACE FUNCTION occupancy_validate_m3(target uuid) RETURNS void LANGUAGE plpgsql AS $$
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
  IF EXISTS(SELECT 1 FROM task t WHERE t.room_id=target AND t.type='CLEANING' AND t.status='IN_PROGRESS' AND EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND status='IN_HOUSE')) THEN
    RAISE EXCEPTION 'CLEANING_ROOM_OCCUPIED' USING ERRCODE='23514';
  END IF;
  PERFORM occupancy_validate_housekeeping(target);
END;
$$;
