-- Last actual occupant departure creates a durable, explicitly desk-authorized intention.
CREATE TABLE room_checkout_intent (
 id uuid PRIMARY KEY, room_id uuid NOT NULL REFERENCES room(id),
 source_event_id uuid UNIQUE REFERENCES stay_event(id), actor_id uuid REFERENCES staff(id),
 occurrence_kind text NOT NULL CHECK(occurrence_kind IN ('NOW','BACKFILL')),
 desk_id uuid REFERENCES device_desk(id), command_id uuid UNIQUE REFERENCES device_command(id),
 version integer NOT NULL DEFAULT 1 CHECK(version>0), created_at timestamptz NOT NULL DEFAULT now(),
 execution_snapshot jsonb CHECK(execution_snapshot IS NULL OR jsonb_typeof(execution_snapshot)='object'),
 captured_at timestamptz, completed_at timestamptz, completed_by uuid REFERENCES staff(id),
 cancelled_at timestamptz, cancellation_reason text,
 completion_kind text CHECK(completion_kind IN ('DEVICE','MANUAL')),
 CHECK((execution_snapshot IS NULL)=(captured_at IS NULL)),
 CHECK((completed_at IS NULL)=(completion_kind IS NULL)),
 CHECK(completed_at IS NULL OR execution_snapshot IS NOT NULL),
 CHECK(completed_at IS NULL OR cancelled_at IS NULL),
 CHECK((cancelled_at IS NULL)=(cancellation_reason IS NULL)),
 CHECK(command_id IS NULL OR desk_id IS NOT NULL),
 CHECK(isfinite(created_at) AND (captured_at IS NULL OR isfinite(captured_at)) AND (completed_at IS NULL OR isfinite(completed_at)) AND (cancelled_at IS NULL OR isfinite(cancelled_at)))
);
CREATE UNIQUE INDEX room_checkout_one_open ON room_checkout_intent(room_id) WHERE completed_at IS NULL AND cancelled_at IS NULL;
CREATE FUNCTION preserve_room_checkout_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ROOM_CHECKOUT_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF (NEW.id,NEW.room_id,NEW.source_event_id,NEW.actor_id,NEW.occurrence_kind,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.room_id,OLD.source_event_id,OLD.actor_id,OLD.occurrence_kind,OLD.created_at)
 OR (OLD.command_id IS NOT NULL AND (NEW.command_id,NEW.desk_id) IS DISTINCT FROM (OLD.command_id,OLD.desk_id))
 OR (OLD.captured_at IS NOT NULL AND (NEW.execution_snapshot,NEW.captured_at) IS DISTINCT FROM (OLD.execution_snapshot,OLD.captured_at))
 OR (OLD.completed_at IS NOT NULL AND (NEW.completed_at,NEW.completed_by,NEW.completion_kind) IS DISTINCT FROM (OLD.completed_at,OLD.completed_by,OLD.completion_kind))
 OR (OLD.cancelled_at IS NOT NULL AND (NEW.cancelled_at,NEW.cancellation_reason) IS DISTINCT FROM (OLD.cancelled_at,OLD.cancellation_reason)) THEN
  RAISE EXCEPTION 'ROOM_CHECKOUT_FACT_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER room_checkout_identity BEFORE UPDATE OR DELETE ON room_checkout_intent FOR EACH ROW EXECUTE FUNCTION preserve_room_checkout_intent();
CREATE TRIGGER room_checkout_no_truncate BEFORE TRUNCATE ON room_checkout_intent FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
ALTER TABLE device_command_card
 ADD COLUMN voided_at timestamptz,
 ADD COLUMN voided_checkout_intent_id uuid REFERENCES room_checkout_intent(id),
 ADD CONSTRAINT device_card_void_pair CHECK((voided_at IS NULL)=(voided_checkout_intent_id IS NULL) AND (voided_at IS NULL OR isfinite(voided_at)));
-- Add a guard, leaving the original immutable physical/binding trigger intact.
CREATE FUNCTION preserve_device_card_void() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE intent_room uuid; command_room uuid;
BEGIN
 IF OLD.voided_at IS NOT NULL AND (NEW.voided_at,NEW.voided_checkout_intent_id,NEW.key_card_id) IS DISTINCT FROM (OLD.voided_at,OLD.voided_checkout_intent_id,OLD.key_card_id) THEN
  RAISE EXCEPTION 'DEVICE_CARD_VOID_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 IF NEW.voided_checkout_intent_id IS NOT NULL THEN
  SELECT room_id INTO intent_room FROM room_checkout_intent WHERE id=NEW.voided_checkout_intent_id AND completed_at=NEW.voided_at;
  SELECT room_id INTO command_room FROM device_command WHERE id=NEW.command_id;
  IF intent_room IS NULL OR intent_room IS DISTINCT FROM command_room THEN RAISE EXCEPTION 'DEVICE_CARD_VOID_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER device_card_void_fact BEFORE UPDATE ON device_command_card FOR EACH ROW EXECUTE FUNCTION preserve_device_card_void();
