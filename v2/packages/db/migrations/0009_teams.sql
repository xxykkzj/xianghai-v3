-- Team metadata never becomes a second source of reservation mode or occupancy.
CREATE TABLE team_category (
  id uuid PRIMARY KEY, name text NOT NULL CHECK(name=btrim(name) AND length(name) BETWEEN 1 AND 100),
  version integer NOT NULL DEFAULT 1 CHECK(version>0), archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX team_category_active_name_idx ON team_category(name) WHERE archived_at IS NULL;
INSERT INTO team_category(id,name) VALUES
 ('70000000-0000-4000-8000-000000000001','平台课程'),
 ('70000000-0000-4000-8000-000000000002','基金会'),
 ('70000000-0000-4000-8000-000000000003','VIP 团队'),
 ('70000000-0000-4000-8000-000000000004','定制团队'),
 ('70000000-0000-4000-8000-000000000005','非定制团队');
CREATE TABLE team (
  id uuid PRIMARY KEY, reservation_id uuid NOT NULL UNIQUE REFERENCES reservation(id),
  name text NOT NULL CHECK(name=btrim(name) AND length(name) BETWEEN 1 AND 100),
  category_id uuid NOT NULL REFERENCES team_category(id),
  category_name_snapshot text NOT NULL CHECK(length(category_name_snapshot) BETWEEN 1 AND 100),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_category_idx ON team(category_id);
CREATE FUNCTION preserve_team_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE category team_category%ROWTYPE; source text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TEAM_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id,NEW.reservation_id,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.reservation_id,OLD.created_at) THEN
    RAISE EXCEPTION 'TEAM_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  SELECT r.source INTO source FROM reservation r WHERE r.id=NEW.reservation_id FOR SHARE;
  IF source IS DISTINCT FROM 'TEAM' THEN RAISE EXCEPTION 'TEAM_RESERVATION_MISMATCH' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    SELECT * INTO category FROM team_category WHERE id=NEW.category_id FOR SHARE;
    IF NOT FOUND OR category.archived_at IS NOT NULL OR NEW.category_name_snapshot IS DISTINCT FROM category.name THEN
      RAISE EXCEPTION 'TEAM_CATEGORY_UNAVAILABLE' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.category_name_snapshot IS DISTINCT FROM OLD.category_name_snapshot THEN
    RAISE EXCEPTION 'TEAM_CATEGORY_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER team_identity BEFORE INSERT OR UPDATE OR DELETE ON team FOR EACH ROW EXECUTE FUNCTION preserve_team_metadata();
CREATE OR REPLACE FUNCTION preserve_reservation_mode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Legacy TEAM orders have no team row; their original mode must remain stable too.
  -- Freezing source prevents a two-step TEAM -> FRONT_DESK -> different mode escape.
  IF OLD.source='TEAM' OR EXISTS(SELECT 1 FROM team WHERE reservation_id=OLD.id) THEN
    IF NEW.source<>'TEAM' OR NEW.mode<>OLD.mode THEN RAISE EXCEPTION 'TEAM_RESERVATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.mode<>OLD.mode AND EXISTS(SELECT 1 FROM room_stay WHERE reservation_id=OLD.id) THEN
    RAISE EXCEPTION 'RESERVATION_MODE_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

-- These partial indexes serve 500-row duplicate warnings; name/phone never become identity keys.
CREATE INDEX person_active_name_idx ON person(name) WHERE archived_at IS NULL;
CREATE INDEX person_active_phone_idx ON person(phone) WHERE archived_at IS NULL AND phone IS NOT NULL;
ALTER TABLE reservation_draft ADD CONSTRAINT reservation_draft_owner_unique UNIQUE(id,actor_id);
CREATE TABLE team_roster_import_batch (
  id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES staff(id), draft_id uuid NOT NULL,
  expected_draft_version integer NOT NULL CHECK(expected_draft_version>0),
  content_hmac text NOT NULL CHECK(content_hmac ~ '^[a-f0-9]{64}$'),
  payload_encrypted jsonb NOT NULL CHECK(protected_envelope(payload_encrypted) AND octet_length(payload_encrypted::text)<=3145728),
  row_count integer NOT NULL CHECK(row_count BETWEEN 0 AND 500),
  state text NOT NULL DEFAULT 'PREVIEW' CHECK(state IN ('PREVIEW','IMPORTED')),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  imported_draft_version integer, imported_response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL CHECK(expires_at>created_at), imported_at timestamptz,
  FOREIGN KEY(draft_id,actor_id) REFERENCES reservation_draft(id,actor_id),
  UNIQUE(actor_id,draft_id,expected_draft_version,content_hmac),
  CHECK((state='PREVIEW' AND imported_at IS NULL AND imported_draft_version IS NULL AND imported_response IS NULL)
    OR (state='IMPORTED' AND imported_at IS NOT NULL AND imported_draft_version IS NOT NULL
      AND imported_draft_version>expected_draft_version AND imported_response IS NOT NULL AND jsonb_typeof(imported_response)='object' AND row_count>0))
);
CREATE INDEX team_roster_import_actor_idx ON team_roster_import_batch(actor_id,created_at DESC);
CREATE FUNCTION roster_error_codes(value text[]) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT cardinality(value)<=20 AND NOT EXISTS(SELECT 1 FROM unnest(value) code WHERE code IS NULL OR code !~ '^[A-Z][A-Z_]{1,63}$');
$$;
CREATE TABLE team_roster_import_row (
  batch_id uuid NOT NULL REFERENCES team_roster_import_batch(id), row_number integer NOT NULL CHECK(row_number BETWEEN 2 AND 1048576),
  member_id uuid NOT NULL, valid boolean NOT NULL, error_codes text[] NOT NULL DEFAULT '{}' CHECK(roster_error_codes(error_codes)),
  PRIMARY KEY(batch_id,row_number), UNIQUE(batch_id,member_id), CHECK(valid=(cardinality(error_codes)=0))
);
CREATE FUNCTION preserve_roster_import_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ROSTER_IMPORT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (NEW.id,NEW.actor_id,NEW.draft_id,NEW.expected_draft_version,NEW.content_hmac,NEW.payload_encrypted,NEW.row_count,NEW.created_at,NEW.expires_at)
   IS DISTINCT FROM (OLD.id,OLD.actor_id,OLD.draft_id,OLD.expected_draft_version,OLD.content_hmac,OLD.payload_encrypted,OLD.row_count,OLD.created_at,OLD.expires_at)
   OR OLD.state='IMPORTED' THEN RAISE EXCEPTION 'ROSTER_IMPORT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER roster_import_immutable BEFORE UPDATE OR DELETE ON team_roster_import_batch FOR EACH ROW EXECUTE FUNCTION preserve_roster_import_batch();
CREATE TRIGGER roster_row_immutable BEFORE UPDATE OR DELETE ON team_roster_import_row FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation();
CREATE FUNCTION check_roster_import_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; batch team_roster_import_batch%ROWTYPE; row_total integer;
BEGIN
 target := CASE WHEN TG_TABLE_NAME='team_roster_import_batch' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'batch_id')::uuid END;
 SELECT * INTO batch FROM team_roster_import_batch WHERE id=target FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT count(*) INTO row_total FROM team_roster_import_row WHERE batch_id=target;
 IF batch.row_count<>row_total OR (batch.state='IMPORTED' AND EXISTS(SELECT 1 FROM team_roster_import_row WHERE batch_id=target AND NOT valid)) THEN
   RAISE EXCEPTION 'ROSTER_IMPORT_ROWS_MISMATCH' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER roster_batch_consistency AFTER INSERT OR UPDATE ON team_roster_import_batch DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_roster_import_consistency();
CREATE CONSTRAINT TRIGGER roster_row_consistency AFTER INSERT ON team_roster_import_row DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_roster_import_consistency();
