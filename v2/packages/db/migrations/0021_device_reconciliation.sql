-- Explicit human reconciliation never rewrites the original hardware outcome.
CREATE TABLE device_command_read_reconciliation (
 read_command_id uuid PRIMARY KEY REFERENCES device_command_result(command_id),
 command_id uuid NOT NULL REFERENCES device_command(id),
 UNIQUE(read_command_id,command_id)
);
CREATE TABLE device_command_reconciliation (
 id uuid PRIMARY KEY,
 command_id uuid NOT NULL REFERENCES device_command(id),
 read_command_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES staff(id),
 decision text NOT NULL CHECK(decision IN ('REGISTER_CARD','ALLOW_REISSUE')),
 key_card_id uuid REFERENCES key_card(id),
 confirmed_count smallint NOT NULL CHECK(confirmed_count BETWEEN 0 AND 100),
 unverified_count smallint NOT NULL CHECK(unverified_count BETWEEN 0 AND 100),
 request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT now() CHECK(isfinite(created_at)),
 CHECK((decision='REGISTER_CARD')=(key_card_id IS NOT NULL)),
 FOREIGN KEY(read_command_id,command_id) REFERENCES device_command_read_reconciliation(read_command_id,command_id),
 UNIQUE(read_command_id,decision)
);
CREATE INDEX device_command_reconciliation_command ON device_command_reconciliation(command_id,created_at,id);
CREATE UNIQUE INDEX device_command_reconciliation_reissue_once ON device_command_reconciliation(command_id) WHERE decision='ALLOW_REISSUE';
CREATE FUNCTION protect_device_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'IMMUTABLE_DEVICE_RECONCILIATION' USING ERRCODE='23514';
END $$;
CREATE TRIGGER device_reconciliation_no_update_delete BEFORE UPDATE OR DELETE ON device_command_reconciliation FOR EACH ROW EXECUTE FUNCTION protect_device_reconciliation();
CREATE TRIGGER device_reconciliation_no_truncate BEFORE TRUNCATE ON device_command_reconciliation FOR EACH STATEMENT EXECUTE FUNCTION protect_device_reconciliation();
CREATE TRIGGER device_read_reconciliation_no_update_delete BEFORE UPDATE OR DELETE ON device_command_read_reconciliation FOR EACH ROW EXECUTE FUNCTION protect_device_reconciliation();
CREATE TRIGGER device_read_reconciliation_no_truncate BEFORE TRUNCATE ON device_command_read_reconciliation FOR EACH STATEMENT EXECUTE FUNCTION protect_device_reconciliation();
