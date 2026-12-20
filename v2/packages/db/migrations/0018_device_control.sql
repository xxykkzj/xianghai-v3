-- Paired devices are a separate principal, never a staff session.
CREATE TABLE device_desk (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
 version integer NOT NULL DEFAULT 1 CHECK(version>0), active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL REFERENCES staff(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE device_desk_building (desk_id uuid NOT NULL REFERENCES device_desk(id), building_id uuid NOT NULL REFERENCES building(id), PRIMARY KEY(desk_id,building_id));
CREATE TABLE device_desk_staff (desk_id uuid NOT NULL REFERENCES device_desk(id), staff_id uuid NOT NULL REFERENCES staff(id), PRIMARY KEY(desk_id,staff_id));
CREATE INDEX device_desk_staff_actor ON device_desk_staff(staff_id,desk_id);
CREATE TABLE device_pairing (
 id uuid PRIMARY KEY, desk_id uuid NOT NULL REFERENCES device_desk(id), code_digest text NOT NULL UNIQUE CHECK(code_digest ~ '^[0-9a-f]{64}$'),
 created_by uuid NOT NULL REFERENCES staff(id), created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 consumed_at timestamptz, consumed_device_id uuid UNIQUE, claim_key uuid UNIQUE, claim_hash text CHECK(claim_hash ~ '^[0-9a-f]{64}$'),
 revoked_at timestamptz, revoked_by uuid REFERENCES staff(id), UNIQUE(id,desk_id),
 CHECK(isfinite(created_at) AND isfinite(expires_at) AND expires_at=created_at+interval '10 minutes'),
 CHECK((consumed_at IS NULL AND consumed_device_id IS NULL AND claim_key IS NULL AND claim_hash IS NULL)
    OR (consumed_at IS NOT NULL AND consumed_device_id IS NOT NULL AND claim_key IS NOT NULL AND claim_hash IS NOT NULL)),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL)), CHECK(consumed_at IS NULL OR revoked_at IS NULL)
);
CREATE TABLE device (
 id uuid PRIMARY KEY, desk_id uuid NOT NULL REFERENCES device_desk(id), pairing_id uuid NOT NULL UNIQUE,
 secret_digest text NOT NULL UNIQUE CHECK(secret_digest ~ '^[0-9a-f]{64}$'), version integer NOT NULL DEFAULT 1 CHECK(version>0),
 program_version text NOT NULL CHECK(length(program_version) BETWEEN 1 AND 80),
 adapter_state text NOT NULL DEFAULT 'UNKNOWN' CHECK(adapter_state IN ('READY','OFFLINE','ERROR','UNKNOWN')),
 last_seen_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz, revoked_by uuid REFERENCES staff(id),
 UNIQUE(id,desk_id), FOREIGN KEY(pairing_id,desk_id) REFERENCES device_pairing(id,desk_id),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL))
);
ALTER TABLE device_pairing ADD CONSTRAINT device_pairing_consumed_fk FOREIGN KEY(consumed_device_id,desk_id) REFERENCES device(id,desk_id);
CREATE UNIQUE INDEX device_one_active_per_desk ON device(desk_id) WHERE revoked_at IS NULL;
CREATE TABLE device_operation (
 device_id uuid NOT NULL REFERENCES device(id), key uuid NOT NULL, operation text NOT NULL CHECK(length(operation) BETWEEN 1 AND 100),
 request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'), response jsonb NOT NULL, status_code integer NOT NULL CHECK(status_code BETWEEN 200 AND 599),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(device_id,key)
);
CREATE TRIGGER device_operation_append_only BEFORE UPDATE OR DELETE ON device_operation FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER device_operation_no_truncate BEFORE TRUNCATE ON device_operation FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE FUNCTION preserve_device_control_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'DEVICE_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='device_pairing' THEN
  IF (NEW.id,NEW.desk_id,NEW.code_digest,NEW.created_by,NEW.created_at,NEW.expires_at) IS DISTINCT FROM (OLD.id,OLD.desk_id,OLD.code_digest,OLD.created_by,OLD.created_at,OLD.expires_at)
   OR (OLD.consumed_at IS NOT NULL AND (NEW.consumed_at,NEW.consumed_device_id,NEW.claim_key,NEW.claim_hash) IS DISTINCT FROM (OLD.consumed_at,OLD.consumed_device_id,OLD.claim_key,OLD.claim_hash))
   OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at,NEW.revoked_by) IS DISTINCT FROM (OLD.revoked_at,OLD.revoked_by)) THEN
   RAISE EXCEPTION 'DEVICE_PAIRING_IMMUTABLE' USING ERRCODE='23514';
  END IF;
 ELSIF (NEW.id,NEW.desk_id,NEW.pairing_id,NEW.secret_digest,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.desk_id,OLD.pairing_id,OLD.secret_digest,OLD.created_at)
  OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at,NEW.revoked_by) IS DISTINCT FROM (OLD.revoked_at,OLD.revoked_by)) THEN
  RAISE EXCEPTION 'DEVICE_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER device_identity BEFORE UPDATE OR DELETE ON device FOR EACH ROW EXECUTE FUNCTION preserve_device_control_identity();
CREATE TRIGGER device_pairing_identity BEFORE UPDATE OR DELETE ON device_pairing FOR EACH ROW EXECUTE FUNCTION preserve_device_control_identity();
