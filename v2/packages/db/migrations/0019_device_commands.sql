-- A physical operation is not an automatically retryable outbox job.
CREATE TABLE device_command (
 id uuid PRIMARY KEY, desk_id uuid NOT NULL REFERENCES device_desk(id), target_device_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES staff(id), room_id uuid REFERENCES room(id), room_stay_id uuid REFERENCES room_stay(id), key_card_id uuid REFERENCES key_card(id),
 kind text NOT NULL CHECK(kind IN ('ISSUE','READ','DISABLE','CHECKOUT')),
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','CLAIMED','SUCCEEDED','FAILED','UNKNOWN')),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'), context jsonb NOT NULL CHECK(jsonb_typeof(context)='object'),
 created_at timestamptz NOT NULL DEFAULT now(), claimed_at timestamptz, unknown_after timestamptz, finished_at timestamptz,
 business_state text NOT NULL DEFAULT 'PENDING' CHECK(business_state IN ('PENDING','APPLIED','REQUIRES_RECONCILIATION','NO_CHANGE')),
 business_applied_at timestamptz CHECK(business_applied_at IS NULL OR isfinite(business_applied_at)),
 business_error text CHECK(length(business_error) BETWEEN 1 AND 100),
 FOREIGN KEY(target_device_id,desk_id) REFERENCES device(id,desk_id),
 CHECK(payload->>'kind'=kind), CHECK(kind='READ' OR room_id IS NOT NULL),
 CHECK(kind!='ISSUE' OR room_stay_id IS NOT NULL), CHECK(kind!='DISABLE' OR key_card_id IS NOT NULL),
 CHECK((claimed_at IS NULL)=(unknown_after IS NULL)), CHECK(unknown_after IS NULL OR unknown_after=claimed_at+interval '360 seconds'),
 CHECK(state!='PENDING' OR (claimed_at IS NULL AND finished_at IS NULL)),
 CHECK(state NOT IN ('CLAIMED','SUCCEEDED','UNKNOWN') OR claimed_at IS NOT NULL),
 CHECK(state!='CLAIMED' OR finished_at IS NULL), CHECK(state NOT IN ('SUCCEEDED','FAILED') OR finished_at IS NOT NULL),
 CHECK(isfinite(created_at) AND (claimed_at IS NULL OR isfinite(claimed_at)) AND (finished_at IS NULL OR isfinite(finished_at)))
);
CREATE INDEX device_command_pending ON device_command(target_device_id,created_at,id) WHERE state='PENDING';
CREATE UNIQUE INDEX device_one_claimed_command ON device_command(target_device_id) WHERE state='CLAIMED';
CREATE INDEX device_command_room_fence ON device_command(room_id) WHERE kind='CHECKOUT' AND state IN ('CLAIMED','UNKNOWN');
CREATE INDEX device_command_owner ON device_command(actor_id,created_at,id);
CREATE TABLE device_command_result (
 command_id uuid PRIMARY KEY REFERENCES device_command(id), result_hash text NOT NULL CHECK(result_hash ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'), reported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE device_command_card (
 command_id uuid NOT NULL REFERENCES device_command(id), ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 99),
 chip_serial text NOT NULL CHECK(length(chip_serial) BETWEEN 1 AND 200), valid tstzrange NOT NULL,
 key_card_id uuid REFERENCES key_card(id), binding_error text CHECK(length(binding_error) BETWEEN 1 AND 100),
 PRIMARY KEY(command_id,ordinal), CHECK(NOT isempty(valid) AND NOT lower_inf(valid) AND NOT upper_inf(valid) AND lower_inc(valid) AND NOT upper_inc(valid))
);
CREATE TRIGGER device_command_result_append_only BEFORE UPDATE OR DELETE ON device_command_result FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER device_command_result_no_truncate BEFORE TRUNCATE ON device_command_result FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE FUNCTION preserve_device_command_fact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'DEVICE_COMMAND_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='device_command' THEN
  IF (NEW.id,NEW.desk_id,NEW.target_device_id,NEW.actor_id,NEW.room_id,NEW.room_stay_id,NEW.key_card_id,NEW.kind,NEW.payload,NEW.context,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.desk_id,OLD.target_device_id,OLD.actor_id,OLD.room_id,OLD.room_stay_id,OLD.key_card_id,OLD.kind,OLD.payload,OLD.context,OLD.created_at)
   OR (OLD.claimed_at IS NOT NULL AND (NEW.claimed_at,NEW.unknown_after) IS DISTINCT FROM (OLD.claimed_at,OLD.unknown_after))
   OR (OLD.state IN ('SUCCEEDED','FAILED') AND (NEW.state,NEW.finished_at) IS DISTINCT FROM (OLD.state,OLD.finished_at))
   OR (OLD.business_applied_at IS NOT NULL AND NEW.business_applied_at IS DISTINCT FROM OLD.business_applied_at)
   OR (OLD.state!='PENDING' AND NEW.state='PENDING')
   OR (OLD.state='UNKNOWN' AND NEW.state='CLAIMED') THEN
   RAISE EXCEPTION 'DEVICE_COMMAND_IMMUTABLE' USING ERRCODE='23514';
  END IF;
 ELSIF (NEW.command_id,NEW.ordinal,NEW.chip_serial,NEW.valid) IS DISTINCT FROM (OLD.command_id,OLD.ordinal,OLD.chip_serial,OLD.valid)
   OR (OLD.key_card_id IS NOT NULL AND NEW.key_card_id IS DISTINCT FROM OLD.key_card_id) THEN
  RAISE EXCEPTION 'DEVICE_CARD_FACT_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER device_command_identity BEFORE UPDATE OR DELETE ON device_command FOR EACH ROW EXECUTE FUNCTION preserve_device_command_fact();
CREATE TRIGGER device_command_card_identity BEFORE UPDATE OR DELETE ON device_command_card FOR EACH ROW EXECUTE FUNCTION preserve_device_command_fact();
CREATE TRIGGER device_command_no_truncate BEFORE TRUNCATE ON device_command FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER device_command_card_no_truncate BEFORE TRUNCATE ON device_command_card FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
