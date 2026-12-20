-- APR-01..08 / IDC-04: durable transport, instance identity and encrypted revisions are separate.
CREATE TABLE approval_mapping (
 id uuid PRIMARY KEY,scope_id text NOT NULL CHECK(length(scope_id) BETWEEN 1 AND 200),template_id text NOT NULL CHECK(length(template_id) BETWEEN 1 AND 200),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),enabled boolean NOT NULL DEFAULT true,
 mapping jsonb NOT NULL CHECK(jsonb_typeof(mapping)='object' AND octet_length(mapping::text)<=65536),
 created_by uuid NOT NULL REFERENCES staff(id),updated_by uuid NOT NULL REFERENCES staff(id),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(scope_id,template_id)
);
CREATE TABLE approval_inbox (
 approval_link text CHECK(approval_link IS NULL OR (length(approval_link)<=2000 AND approval_link LIKE 'https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?%')),
 id uuid PRIMARY KEY,scope_id text NOT NULL CHECK(length(scope_id) BETWEEN 1 AND 200),instance_id text NOT NULL CHECK(length(instance_id) BETWEEN 1 AND 200),
 template_id text NOT NULL CHECK(length(template_id) BETWEEN 1 AND 200),version integer NOT NULL DEFAULT 1 CHECK(version>0),
 source_state text NOT NULL DEFAULT 'UNKNOWN' CHECK(source_state IN('UNKNOWN','RUNNING','AGREED','REFUSED','REVOKED')),
 processing_state text NOT NULL DEFAULT 'RECEIVED' CHECK(processing_state IN('RECEIVED','PROCESSING','NEEDS_ACTION','CREATED','IGNORED','REVOKED')),
 reservation_id uuid UNIQUE REFERENCES reservation(id),revoked_at timestamptz,
 received_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 mapping_id uuid REFERENCES approval_mapping(id),mapping_version integer CHECK(mapping_version>0),
 source_revision_id uuid,normalized_revision_id uuid,
 issues jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(issues)='array' AND jsonb_array_length(issues)<=2008 AND octet_length(issues::text)<=1048576),
 claim_token uuid,lease_until timestamptz,
 UNIQUE(scope_id,instance_id),UNIQUE(id,scope_id),
 CHECK((reservation_id IS NOT NULL)=(processing_state='CREATED')),
 CHECK((revoked_at IS NOT NULL)=(source_state='REVOKED')),
 CHECK(revoked_at IS NULL OR reservation_id IS NOT NULL OR processing_state='REVOKED'),
 CHECK((mapping_id IS NULL)=(mapping_version IS NULL)),CHECK((claim_token IS NULL)=(lease_until IS NULL))
);
CREATE INDEX approval_inbox_work ON approval_inbox(processing_state,received_at,id);
CREATE TABLE approval_payload_revision (
 id uuid PRIMARY KEY,inbox_id uuid NOT NULL REFERENCES approval_inbox(id),kind text NOT NULL CHECK(kind IN('RAW','NORMALIZED','CORRECTION')),
 version integer NOT NULL CHECK(version>0),mapping_version integer CHECK(mapping_version>0),
 payload_encrypted jsonb NOT NULL CHECK(protected_envelope(payload_encrypted) AND octet_length(payload_encrypted::text)<=3145728),
 identity_fingerprints jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(identity_fingerprints)='array' AND jsonb_array_length(identity_fingerprints)<=500 AND octet_length(identity_fingerprints::text)<=131072),
 content_hmac text CHECK(content_hmac ~ '^[a-f0-9]{64}$'),actor_id uuid REFERENCES staff(id),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,inbox_id),UNIQUE(inbox_id,version)
);
ALTER TABLE approval_inbox ADD FOREIGN KEY(source_revision_id,id) REFERENCES approval_payload_revision(id,inbox_id);
ALTER TABLE approval_inbox ADD FOREIGN KEY(normalized_revision_id,id) REFERENCES approval_payload_revision(id,inbox_id);
CREATE TABLE approval_event (
 id uuid PRIMARY KEY,scope_id text NOT NULL,event_id text NOT NULL CHECK(length(event_id) BETWEEN 1 AND 200),message_id text NOT NULL CHECK(length(message_id) BETWEEN 1 AND 200),
 inbox_id uuid NOT NULL,action text NOT NULL CHECK(action IN('START','AGREE','REFUSE','REVOKE','OTHER')),
 occurred_at timestamptz NOT NULL,received_at timestamptz NOT NULL DEFAULT now(),payload_revision_id uuid,
 safe_error_code text CHECK(safe_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
 FOREIGN KEY(inbox_id,scope_id) REFERENCES approval_inbox(id,scope_id),
 FOREIGN KEY(payload_revision_id,inbox_id) REFERENCES approval_payload_revision(id,inbox_id),UNIQUE(scope_id,event_id),
 CHECK(payload_revision_id IS NOT NULL OR safe_error_code IS NOT NULL)
);
CREATE INDEX approval_event_inbox ON approval_event(inbox_id,received_at);
CREATE TABLE approval_row_map (
 inbox_id uuid NOT NULL REFERENCES approval_inbox(id),source_revision_id uuid NOT NULL,row_id uuid NOT NULL,
 original_row_number integer NOT NULL CHECK(original_row_number BETWEEN 1 AND 1048576),source_row_key text CHECK(length(source_row_key)<=200),
 member_id uuid REFERENCES reservation_member(id),PRIMARY KEY(source_revision_id,row_id),UNIQUE(source_revision_id,original_row_number),
 FOREIGN KEY(source_revision_id,inbox_id) REFERENCES approval_payload_revision(id,inbox_id)
);
CREATE TABLE approval_correction_draft (
 id uuid PRIMARY KEY,actor_id uuid NOT NULL REFERENCES staff(id),inbox_id uuid NOT NULL REFERENCES approval_inbox(id),
 inbox_version integer NOT NULL CHECK(inbox_version>0),source_revision_id uuid NOT NULL,mapping_version integer NOT NULL CHECK(mapping_version>0),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),payload_revision_id uuid NOT NULL,
 consumed_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(source_revision_id,inbox_id) REFERENCES approval_payload_revision(id,inbox_id),
 FOREIGN KEY(payload_revision_id,inbox_id) REFERENCES approval_payload_revision(id,inbox_id)
);
ALTER TABLE approval_event ADD UNIQUE(id,inbox_id);
CREATE TABLE approval_attempt (
 id uuid PRIMARY KEY,inbox_id uuid NOT NULL REFERENCES approval_inbox(id),
 phase text NOT NULL CHECK(phase IN('FETCH','PARSE','CREATE','RECOMMEND','SOURCE')),
 outcome text NOT NULL CHECK(outcome IN('SUCCEEDED','FAILED','SKIPPED')),
 safe_code text CHECK(safe_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),actor_id uuid REFERENCES staff(id),revision_id uuid,event_id uuid,
 CHECK(event_id IS NULL OR phase='SOURCE'),FOREIGN KEY(event_id,inbox_id) REFERENCES approval_event(id,inbox_id),
 created_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(revision_id,inbox_id) REFERENCES approval_payload_revision(id,inbox_id)
);
CREATE INDEX approval_attempt_inbox ON approval_attempt(inbox_id,created_at DESC,id);
CREATE TABLE approval_backfill (
 id uuid PRIMARY KEY,scope_id text NOT NULL CHECK(length(scope_id) BETWEEN 1 AND 200),actor_id uuid NOT NULL REFERENCES staff(id),from_at timestamptz NOT NULL,to_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN('PENDING','RUNNING','COMPLETED','FAILED')),version integer NOT NULL DEFAULT 1 CHECK(version>0),
 template_ids text[] NOT NULL CHECK(cardinality(template_ids) BETWEEN 1 AND 100),template_index integer NOT NULL DEFAULT 0,
 cursor_encrypted jsonb CHECK(protected_envelope(cursor_encrypted) AND octet_length(cursor_encrypted::text)<=3145728),
 received_count integer NOT NULL DEFAULT 0 CHECK(received_count>=0),scanned_count integer NOT NULL DEFAULT 0 CHECK(scanned_count>=received_count),completed_at timestamptz,safe_error_code text CHECK(safe_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(to_at>from_at AND to_at<=from_at+interval '31 days'),CHECK(template_index BETWEEN 0 AND cardinality(template_ids))
);
CREATE FUNCTION reject_approval_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END;
$$;
CREATE TRIGGER approval_revision_history BEFORE UPDATE OR DELETE ON approval_payload_revision FOR EACH ROW EXECUTE FUNCTION reject_approval_history_mutation();
CREATE TRIGGER approval_event_history BEFORE UPDATE OR DELETE ON approval_event FOR EACH ROW EXECUTE FUNCTION reject_approval_history_mutation();
CREATE TRIGGER approval_attempt_history BEFORE UPDATE OR DELETE ON approval_attempt FOR EACH ROW EXECUTE FUNCTION reject_approval_history_mutation();
CREATE FUNCTION preserve_approval_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='approval_inbox' THEN
  IF (NEW.id,NEW.scope_id,NEW.instance_id,NEW.template_id,NEW.received_at) IS DISTINCT FROM (OLD.id,OLD.scope_id,OLD.instance_id,OLD.template_id,OLD.received_at) THEN
   RAISE EXCEPTION 'APPROVAL_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.reservation_id IS NOT NULL AND (NEW.reservation_id IS DISTINCT FROM OLD.reservation_id OR NEW.processing_state<>'CREATED') THEN
   RAISE EXCEPTION 'APPROVAL_RESERVATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.source_state<>'REVOKED') THEN
   RAISE EXCEPTION 'APPROVAL_REVOCATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.revoked_at IS NOT NULL AND OLD.reservation_id IS NULL AND NEW.reservation_id IS NOT NULL THEN
   RAISE EXCEPTION 'APPROVAL_REVOCATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='approval_correction_draft' THEN
  IF (NEW.id,NEW.actor_id,NEW.inbox_id,NEW.inbox_version,NEW.source_revision_id,NEW.mapping_version,NEW.created_at)
   IS DISTINCT FROM (OLD.id,OLD.actor_id,OLD.inbox_id,OLD.inbox_version,OLD.source_revision_id,OLD.mapping_version,OLD.created_at)
   OR (OLD.consumed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
   RAISE EXCEPTION 'APPROVAL_DRAFT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='approval_row_map' THEN
  IF (NEW.inbox_id,NEW.source_revision_id,NEW.row_id,NEW.original_row_number,NEW.source_row_key)
   IS DISTINCT FROM (OLD.inbox_id,OLD.source_revision_id,OLD.row_id,OLD.original_row_number,OLD.source_row_key)
   OR (OLD.member_id IS NOT NULL AND NEW.member_id IS DISTINCT FROM OLD.member_id) THEN
   RAISE EXCEPTION 'APPROVAL_ROW_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='approval_mapping' THEN
  IF (NEW.id,NEW.scope_id,NEW.template_id,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.scope_id,OLD.template_id,OLD.created_at,OLD.created_by) THEN
   RAISE EXCEPTION 'APPROVAL_MAPPING_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSE
  IF (NEW.id,NEW.scope_id,NEW.actor_id,NEW.from_at,NEW.to_at,NEW.template_ids,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.scope_id,OLD.actor_id,OLD.from_at,OLD.to_at,OLD.template_ids,OLD.created_at) THEN
   RAISE EXCEPTION 'APPROVAL_BACKFILL_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER approval_inbox_identity BEFORE UPDATE OR DELETE ON approval_inbox FOR EACH ROW EXECUTE FUNCTION preserve_approval_identity();
CREATE TRIGGER approval_draft_identity BEFORE UPDATE OR DELETE ON approval_correction_draft FOR EACH ROW EXECUTE FUNCTION preserve_approval_identity();
CREATE TRIGGER approval_row_identity BEFORE UPDATE OR DELETE ON approval_row_map FOR EACH ROW EXECUTE FUNCTION preserve_approval_identity();
CREATE TRIGGER approval_mapping_identity BEFORE UPDATE OR DELETE ON approval_mapping FOR EACH ROW EXECUTE FUNCTION preserve_approval_identity();
CREATE TRIGGER approval_backfill_identity BEFORE UPDATE OR DELETE ON approval_backfill FOR EACH ROW EXECUTE FUNCTION preserve_approval_identity();
CREATE FUNCTION check_approval_references() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='reservation' THEN
  IF (NEW.source<>'DINGTALK' OR NEW.mode<>'PERSON') AND EXISTS(SELECT 1 FROM approval_inbox WHERE reservation_id=NEW.id) THEN
   RAISE EXCEPTION 'APPROVAL_RESERVATION_MISMATCH' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='approval_inbox' THEN
  IF NEW.reservation_id IS NOT NULL THEN
   PERFORM 1 FROM reservation WHERE id=NEW.reservation_id AND source='DINGTALK' AND mode='PERSON' FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'APPROVAL_RESERVATION_MISMATCH' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.source_revision_id IS NOT NULL AND EXISTS(SELECT 1 FROM approval_payload_revision WHERE id=NEW.source_revision_id AND kind<>'RAW') THEN
   RAISE EXCEPTION 'APPROVAL_REVISION_KIND_MISMATCH' USING ERRCODE='23514'; END IF;
  IF NEW.normalized_revision_id IS NOT NULL AND EXISTS(SELECT 1 FROM approval_payload_revision WHERE id=NEW.normalized_revision_id AND kind<>'NORMALIZED') THEN
   RAISE EXCEPTION 'APPROVAL_REVISION_KIND_MISMATCH' USING ERRCODE='23514'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM approval_payload_revision WHERE id=NEW.source_revision_id AND kind<>'RAW') OR
   EXISTS(SELECT 1 FROM approval_payload_revision WHERE id=NEW.payload_revision_id AND (kind<>'CORRECTION' OR actor_id IS DISTINCT FROM NEW.actor_id)) THEN
   RAISE EXCEPTION 'APPROVAL_DRAFT_REVISION_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER approval_inbox_references BEFORE INSERT OR UPDATE ON approval_inbox FOR EACH ROW EXECUTE FUNCTION check_approval_references();
CREATE TRIGGER approval_draft_references BEFORE INSERT OR UPDATE ON approval_correction_draft FOR EACH ROW EXECUTE FUNCTION check_approval_references();
CREATE TRIGGER approval_reservation_references BEFORE UPDATE OF source,mode ON reservation FOR EACH ROW EXECUTE FUNCTION check_approval_references();
-- The only searchable identity metadata in raw/normalized revisions is one-way HMAC + masked text.
CREATE FUNCTION approval_identity_fingerprints_valid(value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE item jsonb;
BEGIN
 IF jsonb_typeof(value)<>'array' THEN RETURN false; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
  IF jsonb_typeof(item)<>'object' OR NOT coalesce(
   item ?& ARRAY['rowId','type','hmac','masked'] AND item-ARRAY['rowId','type','hmac','masked']='{}'::jsonb
   AND item->>'rowId' ~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
   AND item->>'type' IN('CN_ID','PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT')
   AND item->>'hmac' ~ '^[A-Za-z0-9_-]{43}$' AND length(item->>'masked')<=64
   AND (position('*' in item->>'masked')>0 OR item->>'masked'='[已隐藏]'),false) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END;
$$;
ALTER TABLE approval_payload_revision ADD CHECK(approval_identity_fingerprints_valid(identity_fingerprints));
