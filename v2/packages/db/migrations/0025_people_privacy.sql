-- Preserve reservation/member snapshots while allowing current guest records to change.
ALTER TABLE person ADD COLUMN preferences text[] NOT NULL DEFAULT '{}',
 ADD COLUMN remarks text NOT NULL DEFAULT '' CHECK(length(remarks)<=2000),
 ADD CONSTRAINT person_preferences_size CHECK(cardinality(preferences)<=20 AND array_position(preferences,NULL) IS NULL);
CREATE TABLE retention_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 identity_retention_days integer CHECK(identity_retention_days BETWEEN 1 AND 36500),
 phone_retention_days integer CHECK(phone_retention_days BETWEEN 1 AND 36500),
 export_retention_hours integer NOT NULL DEFAULT 24 CHECK(export_retention_hours BETWEEN 1 AND 168),
 auto_delete_enabled boolean NOT NULL DEFAULT false CHECK(NOT auto_delete_enabled),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO retention_policy(singleton) VALUES(true);
CREATE TABLE personal_export (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES staff(id),
 payload_encrypted jsonb NOT NULL CHECK(protected_envelope(payload_encrypted) AND pg_column_size(payload_encrypted)<=3000000),
 person_count integer NOT NULL CHECK(person_count BETWEEN 1 AND 500),include_full_document boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,CHECK(expires_at>created_at)
);
CREATE INDEX personal_export_actor_expiry ON personal_export(actor_id,expires_at);
