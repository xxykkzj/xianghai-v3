-- NTF-01..03: only outbox owns aggregate delivery state; target outcomes are provider facts.
ALTER TABLE outbox DROP CONSTRAINT outbox_state_check;
ALTER TABLE outbox DROP CONSTRAINT outbox_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_completion_check CHECK ((state IN('SENT','SKIPPED')) = (completed_at IS NOT NULL));
ALTER TABLE outbox ADD CONSTRAINT outbox_state_check CHECK(state IN('PENDING','SENT','FAILED','UNKNOWN','SKIPPED'));
ALTER TABLE outbox ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
 ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),ADD COLUMN next_attempt_at timestamptz;
DROP INDEX outbox_pending_idx;
CREATE INDEX outbox_pending_idx ON outbox(created_at) WHERE state IN('PENDING','FAILED');
CREATE TABLE notification_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),version integer NOT NULL DEFAULT 1 CHECK(version>0),
 recipient_staff_ids uuid[] NOT NULL DEFAULT '{}' CHECK(cardinality(recipient_staff_ids)<=100),
 updated_by uuid REFERENCES staff(id),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notification_template (
 topic text PRIMARY KEY CHECK(topic IN('CHECK_IN','CLEANING','MAINTENANCE','APPROVAL_ATTENTION','NO_SHOW','OVERDUE','RULE_FAILURE')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),enabled boolean NOT NULL DEFAULT true,
 text text NOT NULL CHECK(length(text) BETWEEN 1 AND 2000),updated_by uuid REFERENCES staff(id),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notification_delivery (
 outbox_id uuid PRIMARY KEY REFERENCES outbox(id),
 topic text CHECK(topic IN('CHECK_IN','CLEANING','MAINTENANCE','APPROVAL_ATTENTION','NO_SHOW','OVERDUE','RULE_FAILURE')),
 phase text NOT NULL DEFAULT 'UNPREPARED' CHECK(phase IN('UNPREPARED','READY','SUBMITTING','AWAITING_RESULT','COMPLETE')),
 scope_id text CHECK(length(scope_id) BETWEEN 1 AND 200),agent_id text CHECK(length(agent_id) BETWEEN 1 AND 200),
 business_reference text CHECK(length(business_reference)<=200),template_version integer CHECK(template_version>=0),
 rendered_text text CHECK(length(rendered_text) BETWEEN 1 AND 2000),recipient_staff_ids uuid[] NOT NULL DEFAULT '{}' CHECK(cardinality(recipient_staff_ids)<=100),
 task_id text CHECK(length(task_id) BETWEEN 1 AND 200),frozen_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(phase<>'AWAITING_RESULT' OR task_id IS NOT NULL),CHECK(phase NOT IN('READY','SUBMITTING','AWAITING_RESULT') OR frozen_at IS NOT NULL)
);
ALTER TABLE dingtalk_identity ADD UNIQUE(id,staff_id,user_id);
CREATE TABLE notification_recipient (
 outbox_id uuid NOT NULL REFERENCES notification_delivery(outbox_id),staff_id uuid NOT NULL REFERENCES staff(id),
 identity_id uuid NOT NULL,user_id text NOT NULL CHECK(length(user_id) BETWEEN 1 AND 200),
 outcome text NOT NULL DEFAULT 'UNSENT' CHECK(outcome IN('UNSENT','ACCEPTED','SUCCEEDED','FAILED','INVALID','FORBIDDEN','UNKNOWN')),
 read boolean,safe_code text CHECK(safe_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),task_id text CHECK(length(task_id) BETWEEN 1 AND 200),
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(outbox_id,staff_id),UNIQUE(outbox_id,user_id),
 FOREIGN KEY(identity_id,staff_id,user_id) REFERENCES dingtalk_identity(id,staff_id,user_id),
 CHECK(outcome<>'ACCEPTED' OR task_id IS NOT NULL),CHECK(read IS NULL OR outcome='SUCCEEDED')
);
CREATE TABLE notification_attempt (
 id uuid PRIMARY KEY,outbox_id uuid NOT NULL REFERENCES notification_delivery(outbox_id),attempt_no integer NOT NULL CHECK(attempt_no>0),
 phase text NOT NULL CHECK(phase IN('SUBMIT','QUERY')),recipient_staff_ids uuid[] NOT NULL CHECK(cardinality(recipient_staff_ids)<=100),
 outcome text NOT NULL CHECK(outcome IN('ACCEPTED','REJECTED','UNKNOWN','PENDING','COMPLETE')),
 task_id text CHECK(length(task_id) BETWEEN 1 AND 200),safe_code text CHECK(safe_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
 results jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(results)='array' AND jsonb_array_length(results)<=100 AND octet_length(results::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(outbox_id,attempt_no),
 CHECK(phase<>'QUERY' OR task_id IS NOT NULL),CHECK(outcome<>'ACCEPTED' OR task_id IS NOT NULL)
);
CREATE FUNCTION preserve_notification_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR TG_TABLE_NAME='notification_attempt' THEN RAISE EXCEPTION 'NOTIFICATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='notification_delivery' THEN
  IF (NEW.outbox_id,NEW.created_at) IS DISTINCT FROM (OLD.outbox_id,OLD.created_at)
   OR (OLD.frozen_at IS NOT NULL AND (NEW.topic,NEW.scope_id,NEW.agent_id,NEW.business_reference,NEW.template_version,NEW.rendered_text,NEW.recipient_staff_ids,NEW.frozen_at)
   IS DISTINCT FROM (OLD.topic,OLD.scope_id,OLD.agent_id,OLD.business_reference,OLD.template_version,OLD.rendered_text,OLD.recipient_staff_ids,OLD.frozen_at)) THEN
   RAISE EXCEPTION 'NOTIFICATION_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSE
  IF (NEW.outbox_id,NEW.staff_id,NEW.identity_id,NEW.user_id) IS DISTINCT FROM (OLD.outbox_id,OLD.staff_id,OLD.identity_id,OLD.user_id)
   OR (OLD.outcome='SUCCEEDED' AND (NEW.outcome<>'SUCCEEDED' OR NEW.task_id IS DISTINCT FROM OLD.task_id)) THEN
   RAISE EXCEPTION 'NOTIFICATION_RECIPIENT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER notification_delivery_history BEFORE UPDATE OR DELETE ON notification_delivery FOR EACH ROW EXECUTE FUNCTION preserve_notification_history();
CREATE TRIGGER notification_recipient_history BEFORE UPDATE OR DELETE ON notification_recipient FOR EACH ROW EXECUTE FUNCTION preserve_notification_history();
CREATE TRIGGER notification_attempt_history BEFORE UPDATE OR DELETE ON notification_attempt FOR EACH ROW EXECUTE FUNCTION preserve_notification_history();
CREATE FUNCTION notification_touch_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM notification_delivery WHERE outbox_id=NEW.outbox_id FOR NO KEY UPDATE;
 RETURN NEW;
END;
$$;
CREATE TRIGGER notification_recipient_parent_lock BEFORE INSERT OR UPDATE ON notification_recipient FOR EACH ROW EXECUTE FUNCTION notification_touch_delivery();
CREATE TRIGGER notification_attempt_parent_lock BEFORE INSERT ON notification_attempt FOR EACH ROW EXECUTE FUNCTION notification_touch_delivery();
CREATE FUNCTION check_notification_targets() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; frozen uuid[]; actual uuid[];is_frozen boolean;
BEGIN
 target:=NEW.outbox_id;
 SELECT recipient_staff_ids,frozen_at IS NOT NULL INTO frozen,is_frozen FROM notification_delivery WHERE outbox_id=target;
 SELECT coalesce(array_agg(staff_id ORDER BY staff_id),'{}'::uuid[]) INTO actual FROM notification_recipient WHERE outbox_id=target;
 IF is_frozen AND (SELECT coalesce(array_agg(x ORDER BY x),'{}'::uuid[]) FROM unnest(frozen) x) IS DISTINCT FROM actual THEN
  RAISE EXCEPTION 'NOTIFICATION_TARGET_MISMATCH' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='notification_attempt' THEN
  IF NOT NEW.recipient_staff_ids<@frozen THEN RAISE EXCEPTION 'NOTIFICATION_ATTEMPT_TARGET_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER notification_delivery_targets AFTER INSERT OR UPDATE ON notification_delivery DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_notification_targets();
CREATE CONSTRAINT TRIGGER notification_recipient_targets AFTER INSERT OR UPDATE ON notification_recipient DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_notification_targets();
CREATE CONSTRAINT TRIGGER notification_attempt_targets AFTER INSERT ON notification_attempt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_notification_targets();
