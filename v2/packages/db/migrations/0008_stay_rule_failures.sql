-- Operational diagnostics survive rollback without inventing successful rule outcomes.
-- stay_rule_execution remains append-only and unchanged.
CREATE TABLE stay_rule_failure (
 id uuid PRIMARY KEY,
 reservation_id uuid NOT NULL REFERENCES reservation(id),
 rule text NOT NULL CHECK(rule IN ('NO_SHOW','OVERDUE','EVALUATION')),
 subject_kind text NOT NULL CHECK(subject_kind IN ('RESERVATION','STAY','OCCUPANT')),
 subject_id uuid NOT NULL,
 business_date date NOT NULL CHECK(isfinite(business_date)),
 settings_version integer CHECK(settings_version>0),
 error_code text NOT NULL CHECK(error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
 first_seen_at timestamptz NOT NULL DEFAULT now() CHECK(isfinite(first_seen_at)),
 last_seen_at timestamptz NOT NULL DEFAULT now() CHECK(isfinite(last_seen_at) AND last_seen_at>=first_seen_at),
 attempts integer NOT NULL DEFAULT 1 CHECK(attempts>0),
 resolved_at timestamptz CHECK(resolved_at IS NULL OR isfinite(resolved_at)),
 notification_queued_at timestamptz CHECK(notification_queued_at IS NULL OR isfinite(notification_queued_at)),
 notification_attempts integer NOT NULL DEFAULT 0 CHECK(notification_attempts BETWEEN 0 AND 5),
 CHECK(notification_queued_at IS NULL OR notification_attempts>0),
 -- A failure and its notification intent are durable together. Queue wakeup is deliberately separate.
 CONSTRAINT stay_rule_failure_outbox_fk FOREIGN KEY(id) REFERENCES outbox(id) DEFERRABLE INITIALLY DEFERRED,
 UNIQUE(reservation_id,business_date,rule,error_code)
);
CREATE INDEX stay_rule_failure_unresolved_idx ON stay_rule_failure(reservation_id,last_seen_at) WHERE resolved_at IS NULL;
CREATE INDEX stay_rule_failure_notify_idx ON stay_rule_failure(first_seen_at,id) WHERE notification_queued_at IS NULL AND notification_attempts<5;
CREATE FUNCTION validate_stay_rule_failure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'RULE_FAILURE_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.id,NEW.reservation_id,NEW.rule,NEW.subject_kind,NEW.subject_id,NEW.business_date,NEW.error_code,NEW.first_seen_at)
    IS DISTINCT FROM (OLD.id,OLD.reservation_id,OLD.rule,OLD.subject_kind,OLD.subject_id,OLD.business_date,OLD.error_code,OLD.first_seen_at) THEN
   RAISE EXCEPTION 'RULE_FAILURE_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.attempts<OLD.attempts OR NEW.notification_attempts<OLD.notification_attempts OR NEW.last_seen_at<OLD.last_seen_at
    OR (OLD.notification_queued_at IS NOT NULL AND NEW.notification_queued_at IS DISTINCT FROM OLD.notification_queued_at) THEN
   RAISE EXCEPTION 'RULE_FAILURE_PROGRESS_IMMUTABLE' USING ERRCODE='23514';
  END IF;
 END IF;
 IF (NEW.subject_kind='RESERVATION' AND NEW.subject_id<>NEW.reservation_id)
   OR (NEW.subject_kind='STAY' AND NOT EXISTS(SELECT 1 FROM room_stay WHERE id=NEW.subject_id AND reservation_id=NEW.reservation_id))
   OR (NEW.subject_kind='OCCUPANT' AND NOT EXISTS(SELECT 1 FROM room_stay_occupant WHERE id=NEW.subject_id AND reservation_id=NEW.reservation_id)) THEN
  RAISE EXCEPTION 'RULE_FAILURE_SUBJECT_MISMATCH' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
-- No occupancy_touch trigger: recording a failed operation must not retry its failed inventory mutation.
CREATE TRIGGER stay_rule_failure_integrity BEFORE INSERT OR UPDATE OR DELETE ON stay_rule_failure FOR EACH ROW EXECUTE FUNCTION validate_stay_rule_failure();
CREATE TRIGGER stay_rule_failure_no_truncate BEFORE TRUNCATE ON stay_rule_failure FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
