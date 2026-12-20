-- Append-only provenance, no source PII in migration ledgers. Source restores are read-only.
CREATE TABLE legacy_import_run (
 id uuid PRIMARY KEY, namespace text NOT NULL CHECK(namespace ~ '^[a-z][a-z0-9_-]{2,63}$'),
 snapshot_fingerprint text NOT NULL CHECK(snapshot_fingerprint ~ '^[a-f0-9]{64}$'),
 schema_fingerprint text NOT NULL CHECK(schema_fingerprint ~ '^[a-f0-9]{64}$'),
 supplement_fingerprint text NOT NULL CHECK(supplement_fingerprint ~ '^[a-f0-9]{64}$'),
 transform_version text NOT NULL CHECK(transform_version='legacy-v1'),
 state text NOT NULL CHECK(state IN ('APPLIED','NEEDS_REVIEW')),
 counts jsonb NOT NULL CHECK(jsonb_typeof(counts)='object'), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(namespace,snapshot_fingerprint,supplement_fingerprint,transform_version)
);
CREATE TABLE legacy_import_map (
 namespace text NOT NULL, entity text NOT NULL CHECK(entity ~ '^[a-z_]{1,60}$'),
 source_key text NOT NULL CHECK(source_key ~ '^[A-Za-z0-9:_-]{1,100}$'),
 target_id uuid NOT NULL, run_id uuid NOT NULL REFERENCES legacy_import_run(id),
 source_fingerprint text NOT NULL CHECK(source_fingerprint ~ '^[a-f0-9]{64}$'),
 target_fingerprint text NOT NULL CHECK(target_fingerprint ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(namespace,entity,source_key),UNIQUE(entity,target_id)
);
CREATE TABLE legacy_import_difference (
 run_id uuid NOT NULL REFERENCES legacy_import_run(id), entity text NOT NULL CHECK(entity ~ '^[a-z_]{1,60}$'),
 source_key text NOT NULL CHECK(source_key ~ '^[A-Za-z0-9:_-]{1,100}$'),
 code text NOT NULL CHECK(code ~ '^[A-Z][A-Z_]{2,80}$'), severity text NOT NULL CHECK(severity='UNBOUND'),
 PRIMARY KEY(run_id,entity,source_key,code)
);
CREATE TABLE reservation_room_demand (
 id uuid PRIMARY KEY,reservation_id uuid NOT NULL REFERENCES reservation(id),room_type_id uuid NOT NULL REFERENCES room_type(id),
 during daterange NOT NULL CHECK(finite_stay_range(during)),room_count integer NOT NULL CHECK(room_count BETWEEN 1 AND 100),
 gender_key text CHECK(gender_key IN ('MALE','FEMALE')),
 state text NOT NULL DEFAULT 'UNALLOCATED' CHECK(state IN ('UNALLOCATED','ALLOCATED','CANCELLED')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservation_demand_pending ON reservation_room_demand(reservation_id) WHERE state='UNALLOCATED';
CREATE FUNCTION preserve_legacy_import_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'LEGACY_IMPORT_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END;
$$;
CREATE TRIGGER legacy_run_history BEFORE UPDATE OR DELETE OR TRUNCATE ON legacy_import_run FOR EACH STATEMENT EXECUTE FUNCTION preserve_legacy_import_ledger();
CREATE TRIGGER legacy_map_history BEFORE UPDATE OR DELETE OR TRUNCATE ON legacy_import_map FOR EACH STATEMENT EXECUTE FUNCTION preserve_legacy_import_ledger();
CREATE TRIGGER legacy_difference_history BEFORE UPDATE OR DELETE OR TRUNCATE ON legacy_import_difference FOR EACH STATEMENT EXECUTE FUNCTION preserve_legacy_import_ledger();
CREATE FUNCTION validate_reservation_room_demand() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM reservation r WHERE r.id=NEW.reservation_id AND NEW.during <@ r.during AND (NEW.state<>'UNALLOCATED' OR r.status='ACTIVE'))
 THEN RAISE EXCEPTION 'ROOM_DEMAND_RESERVATION_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER reservation_demand_range BEFORE INSERT OR UPDATE ON reservation_room_demand FOR EACH ROW EXECUTE FUNCTION validate_reservation_room_demand();
