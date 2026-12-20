-- Explicit production identity, durable operational runs and controlled retention.
-- Existing SQL/checksums and immutable business/audit history are preserved.
ALTER TABLE environment_marker DROP CONSTRAINT environment_marker_purpose_check;
ALTER TABLE environment_marker ADD CONSTRAINT environment_marker_purpose_check CHECK(purpose IN ('TEST','UAT','PRODUCTION'));
ALTER TABLE environment_marker ADD COLUMN recovery_required boolean NOT NULL DEFAULT false,
 ADD COLUMN recovery_backup_id uuid,ADD COLUMN recovery_manifest_sha text CHECK(recovery_manifest_sha IS NULL OR recovery_manifest_sha ~ '^[a-f0-9]{64}$');

CREATE TABLE operational_run (
 id uuid PRIMARY KEY,kind text NOT NULL CHECK(kind IN ('BACKUP','RESTORE')),
 period text NOT NULL CHECK(period ~ '^\d{4}-\d{2}(-\d{2})?$'),
 state text NOT NULL CHECK(state IN ('RUNNING','SUCCEEDED','FAILED')),
 attempts integer NOT NULL DEFAULT 1 CHECK(attempts>0),
 started_at timestamptz NOT NULL CHECK(isfinite(started_at)),lease_until timestamptz NOT NULL CHECK(isfinite(lease_until)),
 finished_at timestamptz,error_code text CHECK(error_code IN ('BACKUP_FAILED','RESTORE_FAILED','RUN_INTERRUPTED')),
 artifact_id uuid,metadata jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(metadata)='object' AND pg_column_size(metadata)<=65536),
 UNIQUE(kind,period),CHECK(lease_until>started_at),
 CHECK((state='RUNNING' AND finished_at IS NULL AND error_code IS NULL) OR
       (state='SUCCEEDED' AND finished_at IS NOT NULL AND error_code IS NULL) OR
       (state='FAILED' AND finished_at IS NOT NULL AND error_code IS NOT NULL))
);
CREATE INDEX operational_run_latest ON operational_run(kind,started_at DESC,id);

CREATE TABLE retention_run (
 id uuid PRIMARY KEY,actor_id uuid NOT NULL REFERENCES staff(id),snapshot text NOT NULL CHECK(snapshot ~ '^[a-f0-9]{64}$'),
 cutoff timestamptz NOT NULL CHECK(isfinite(cutoff)),manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object' AND pg_column_size(manifest)<=1048576),
 state text NOT NULL CHECK(state IN ('PREVIEW','COMPLETED')),created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,
 CHECK((state='PREVIEW' AND completed_at IS NULL) OR (state='COMPLETED' AND completed_at IS NOT NULL))
);
CREATE FUNCTION preserve_operational_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'OPERATIONAL_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='operational_run' THEN
  IF OLD.state='SUCCEEDED' OR (NEW.id,NEW.kind,NEW.period) IS DISTINCT FROM (OLD.id,OLD.kind,OLD.period)
   OR NEW.attempts<OLD.attempts THEN RAISE EXCEPTION 'OPERATIONAL_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSE
  IF OLD.state='COMPLETED' OR (NEW.id,NEW.actor_id,NEW.snapshot,NEW.cutoff,NEW.manifest,NEW.created_at)
   IS DISTINCT FROM (OLD.id,OLD.actor_id,OLD.snapshot,OLD.cutoff,OLD.manifest,OLD.created_at) THEN
   RAISE EXCEPTION 'OPERATIONAL_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER operational_history BEFORE UPDATE OR DELETE ON operational_run FOR EACH ROW EXECUTE FUNCTION preserve_operational_history();
CREATE TRIGGER retention_history BEFORE UPDATE OR DELETE ON retention_run FOR EACH ROW EXECUTE FUNCTION preserve_operational_history();
CREATE TRIGGER operational_no_truncate BEFORE TRUNCATE ON operational_run FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER retention_no_truncate BEFORE TRUNCATE ON retention_run FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();

-- Retire only expiring preparation payloads; keep ownership, IDs, hashes and row metadata.
ALTER TABLE inventory_import_batch ADD COLUMN retired_at timestamptz,
 ADD COLUMN retention_run_id uuid REFERENCES retention_run(id),
 ADD CONSTRAINT inventory_retirement_pair CHECK((retired_at IS NULL)=(retention_run_id IS NULL)),
 ADD CONSTRAINT inventory_retirement_payload CHECK(retired_at IS NULL OR
 (normalized_rows='[]'::jsonb AND expected_versions='[]'::jsonb AND preview->>'retired'='true'
  AND (imported_response IS NULL OR imported_response->>'code'='RETAINED_DATA_EXPIRED')));
ALTER TABLE reservation_draft ADD COLUMN retired_at timestamptz,
 ADD COLUMN retention_run_id uuid REFERENCES retention_run(id),
 ALTER COLUMN payload_encrypted DROP NOT NULL,
 ADD CONSTRAINT draft_retirement_pair CHECK((retired_at IS NULL)=(retention_run_id IS NULL)),
 ADD CONSTRAINT draft_retirement_payload CHECK((retired_at IS NULL AND payload_encrypted IS NOT NULL) OR (retired_at IS NOT NULL AND payload_encrypted IS NULL));
ALTER TABLE team_roster_import_batch ADD COLUMN retired_at timestamptz,
 ADD COLUMN retention_run_id uuid REFERENCES retention_run(id),
 ALTER COLUMN payload_encrypted DROP NOT NULL,
 ADD CONSTRAINT roster_retirement_pair CHECK((retired_at IS NULL)=(retention_run_id IS NULL)),
 ADD CONSTRAINT roster_retirement_payload CHECK((retired_at IS NULL AND payload_encrypted IS NOT NULL) OR
 (retired_at IS NOT NULL AND payload_encrypted IS NULL AND (imported_response IS NULL OR imported_response->>'code'='RETAINED_DATA_EXPIRED')));

CREATE FUNCTION authorized_retirement(resource text,identity uuid,run_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce(current_setting('hms.retention_run',true)=run_id::text,false)
 AND EXISTS(SELECT 1 FROM retention_run r WHERE r.id=run_id AND r.state='PREVIEW'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.manifest->'entries') e WHERE e->>'table'=resource AND e->>'id'=identity::text));
$$;
CREATE FUNCTION preserve_retired_payload() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_json jsonb; new_json jsonb; allowed text[];
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'RETENTION_TOMBSTONE_REQUIRED' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.retired_at IS NOT NULL THEN RAISE EXCEPTION 'RETENTION_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.retired_at IS NOT NULL THEN RAISE EXCEPTION 'RETAINED_DATA_EXPIRED' USING ERRCODE='23514'; END IF;
 IF NEW.retired_at IS NULL THEN RETURN NEW; END IF;
 IF NOT authorized_retirement(TG_TABLE_NAME,NEW.id,NEW.retention_run_id) THEN RAISE EXCEPTION 'RETENTION_CONFIRMATION_REQUIRED' USING ERRCODE='23514'; END IF;
 allowed:=CASE WHEN TG_TABLE_NAME='inventory_import_batch' THEN ARRAY['retired_at','retention_run_id','normalized_rows','expected_versions','preview','imported_response']
  ELSE ARRAY['retired_at','retention_run_id','payload_encrypted','imported_response'] END;
 old_json:=to_jsonb(OLD)-allowed;new_json:=to_jsonb(NEW)-allowed;
 IF old_json IS DISTINCT FROM new_json THEN RAISE EXCEPTION 'RETENTION_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_retirement_guard BEFORE INSERT OR UPDATE OR DELETE ON inventory_import_batch FOR EACH ROW EXECUTE FUNCTION preserve_retired_payload();
CREATE TRIGGER draft_retirement_guard BEFORE INSERT OR UPDATE OR DELETE ON reservation_draft FOR EACH ROW EXECUTE FUNCTION preserve_retired_payload();
CREATE TRIGGER roster_retirement_guard BEFORE INSERT OR UPDATE OR DELETE ON team_roster_import_batch FOR EACH ROW EXECUTE FUNCTION preserve_retired_payload();
CREATE TRIGGER inventory_retirement_no_truncate BEFORE TRUNCATE ON inventory_import_batch FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE TRIGGER draft_retirement_no_truncate BEFORE TRUNCATE ON reservation_draft FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation();
CREATE OR REPLACE FUNCTION preserve_roster_import_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ROSTER_IMPORT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 -- The separate retirement guard limits the exact changed columns and retains all row metadata.
 IF OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL AND authorized_retirement(TG_TABLE_NAME,NEW.id,NEW.retention_run_id) THEN RETURN NEW; END IF;
 IF (NEW.id,NEW.actor_id,NEW.draft_id,NEW.expected_draft_version,NEW.content_hmac,NEW.payload_encrypted,NEW.row_count,NEW.created_at,NEW.expires_at)
   IS DISTINCT FROM (OLD.id,OLD.actor_id,OLD.draft_id,OLD.expected_draft_version,OLD.content_hmac,OLD.payload_encrypted,OLD.row_count,OLD.created_at,OLD.expires_at)
   OR OLD.state='IMPORTED' THEN RAISE EXCEPTION 'ROSTER_IMPORT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
