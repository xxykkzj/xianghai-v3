-- Shared catalog lock serializes matching/clearance/arrival with newly matching entries and identity edits.
CREATE TABLE blacklist_catalog (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),version integer NOT NULL DEFAULT 1 CHECK(version>0),updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO blacklist_catalog(singleton) VALUES(true);
ALTER TABLE blacklist_entry ADD COLUMN document_type text CHECK(document_type IN ('CN_ID','PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT')),
 ADD COLUMN number_encrypted jsonb, ADD COLUMN document_masked text,
 ADD CONSTRAINT blacklist_protected_document CHECK ((document_type IS NULL AND number_encrypted IS NULL AND document_masked IS NULL) OR (document_type IS NOT NULL AND number_encrypted IS NOT NULL AND protected_envelope(number_encrypted) AND pg_column_size(number_encrypted)<=4096 AND number_hmac IS NOT NULL AND document_masked IS NOT NULL AND length(document_masked)<=64 AND (document_masked LIKE '%*%' OR document_masked='[已隐藏]')));
CREATE FUNCTION blacklist_catalog_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE blacklist_catalog SET version=version+1,updated_at=clock_timestamp() WHERE singleton;
 RETURN NULL;
END $$;
CREATE TRIGGER blacklist_catalog_write BEFORE INSERT OR UPDATE OR DELETE ON blacklist_entry FOR EACH STATEMENT EXECUTE FUNCTION blacklist_catalog_write();
CREATE FUNCTION blacklist_entry_version() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.id<>OLD.id THEN RAISE EXCEPTION 'blacklist identity immutable' USING ERRCODE='23514'; END IF;
 NEW.version=OLD.version+1; NEW.updated_at=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER blacklist_entry_version BEFORE UPDATE ON blacklist_entry FOR EACH ROW EXECUTE FUNCTION blacklist_entry_version();
ALTER TABLE reservation_member ADD COLUMN blacklist_override_matches jsonb NOT NULL DEFAULT '[]'::jsonb,
 ADD COLUMN blacklist_override_person_version integer CHECK(blacklist_override_person_version>0),
 ADD CONSTRAINT blacklist_override_snapshot_shape CHECK(jsonb_typeof(blacklist_override_matches)='array' AND jsonb_array_length(blacklist_override_matches)<=100);
-- Preserve the original roster identity separately from the editable current person identity.
ALTER TABLE reservation_member ADD COLUMN document_hmac_snapshot text CHECK(document_hmac_snapshot ~ '^[A-Za-z0-9_-]{43}$');
-- Backfill only the identity still consistent with both historical display fields; unknown history stays null.
UPDATE reservation_member m SET document_hmac_snapshot=i.number_hmac FROM person_identity i
 WHERE m.person_id=i.person_id AND m.document_type_snapshot=i.doc_type AND m.document_masked_snapshot=i.masked;
CREATE FUNCTION preserve_member_document_hmac() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.document_hmac_snapshot IS NOT NULL AND NEW.document_hmac_snapshot IS DISTINCT FROM OLD.document_hmac_snapshot
 THEN RAISE EXCEPTION 'MEMBER_DOCUMENT_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_member_document_hmac BEFORE UPDATE ON reservation_member FOR EACH ROW EXECUTE FUNCTION preserve_member_document_hmac();
CREATE TABLE blacklist_import_batch (
 id uuid PRIMARY KEY,actor_id uuid NOT NULL REFERENCES staff(id),content_hmac text NOT NULL CHECK(content_hmac ~ '^[a-f0-9]{64}$'),
 payload_encrypted jsonb NOT NULL CHECK(protected_envelope(payload_encrypted) AND pg_column_size(payload_encrypted)<=3000000),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),state text NOT NULL DEFAULT 'PREVIEW' CHECK(state IN ('PREVIEW','IMPORTED')),
 entry_ids uuid[] NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 CHECK(expires_at>created_at),CHECK(cardinality(entry_ids)<=500),CHECK((state='PREVIEW' AND cardinality(entry_ids)=0) OR state='IMPORTED')
);
CREATE INDEX blacklist_import_actor_content ON blacklist_import_batch(actor_id,content_hmac);
