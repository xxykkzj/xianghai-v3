-- HK-02/06, IAM-03/04: independent mini audience; never persist usable credentials.
CREATE TABLE wechat_binding (
 id uuid PRIMARY KEY, staff_id uuid NOT NULL REFERENCES staff(id),
 openid_hmac text NOT NULL CHECK(openid_hmac ~ '^[a-f0-9]{64}$'),
 version integer NOT NULL DEFAULT 1 CHECK(version>0), created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz, revoked_by uuid REFERENCES staff(id),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL))
);
CREATE UNIQUE INDEX wechat_binding_staff_active ON wechat_binding(staff_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX wechat_binding_openid_active ON wechat_binding(openid_hmac) WHERE revoked_at IS NULL;
CREATE TABLE invitation (
 id uuid PRIMARY KEY,staff_id uuid NOT NULL REFERENCES staff(id),code_hmac text NOT NULL UNIQUE CHECK(code_hmac ~ '^[a-f0-9]{64}$'),
 created_by uuid NOT NULL REFERENCES staff(id),created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 consumed_at timestamptz,consumed_binding_id uuid REFERENCES wechat_binding(id),revoked_at timestamptz,
 CHECK(expires_at>created_at),CHECK((consumed_at IS NULL)=(consumed_binding_id IS NULL)),
 CHECK(consumed_at IS NULL OR (consumed_at>=created_at AND consumed_at<expires_at))
);
CREATE INDEX invitation_staff ON invitation(staff_id,created_at DESC);
CREATE TABLE mini_session (
 id uuid PRIMARY KEY,token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 code_hmac text NOT NULL UNIQUE CHECK(code_hmac ~ '^[a-f0-9]{64}$'),openid_hmac text NOT NULL CHECK(openid_hmac ~ '^[a-f0-9]{64}$'),
 binding_id uuid REFERENCES wechat_binding(id),purpose text NOT NULL CHECK(purpose IN('BIND','HOUSEKEEPING')),
 created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,revoked_at timestamptz,
 CHECK(expires_at>created_at),CHECK((purpose='BIND')=(binding_id IS NULL))
);
CREATE INDEX mini_session_binding ON mini_session(binding_id);
CREATE TABLE mini_auth_attempt (
 id uuid PRIMARY KEY,code_hmac text NOT NULL UNIQUE CHECK(code_hmac ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN('PENDING','SUCCEEDED','FAILED')),
 session_id uuid UNIQUE REFERENCES mini_session(id),created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((state='SUCCEEDED')=(session_id IS NOT NULL))
);
CREATE FUNCTION preserve_wechat_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'WECHAT_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.id<>OLD.id OR NEW.created_at<>OLD.created_at THEN RAISE EXCEPTION 'WECHAT_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='wechat_binding' THEN
  IF NEW.staff_id<>OLD.staff_id OR NEW.openid_hmac<>OLD.openid_hmac OR
   (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by)) THEN
   RAISE EXCEPTION 'WECHAT_BINDING_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='invitation' THEN
  IF NEW.staff_id<>OLD.staff_id OR NEW.code_hmac<>OLD.code_hmac OR NEW.created_by<>OLD.created_by OR NEW.expires_at<>OLD.expires_at OR
   (OLD.consumed_at IS NOT NULL AND (NEW.consumed_at IS DISTINCT FROM OLD.consumed_at OR NEW.consumed_binding_id IS DISTINCT FROM OLD.consumed_binding_id)) OR
   (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) OR
   (OLD.revoked_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN
   RAISE EXCEPTION 'WECHAT_INVITATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='mini_session' THEN
  IF NEW.token_hash<>OLD.token_hash OR NEW.code_hmac<>OLD.code_hmac OR NEW.openid_hmac<>OLD.openid_hmac OR
   (OLD.purpose='HOUSEKEEPING' AND (NEW.purpose<>OLD.purpose OR NEW.binding_id IS DISTINCT FROM OLD.binding_id OR NEW.expires_at<>OLD.expires_at)) OR
   (NEW.expires_at<>OLD.expires_at AND NOT(OLD.purpose='BIND' AND NEW.purpose='HOUSEKEEPING')) OR
   (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.purpose<>OLD.purpose OR NEW.binding_id IS DISTINCT FROM OLD.binding_id)) THEN
   RAISE EXCEPTION 'MINI_SESSION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.code_hmac<>OLD.code_hmac OR (OLD.state<>'PENDING' AND (NEW.state<>OLD.state OR NEW.session_id IS DISTINCT FROM OLD.session_id)) THEN
   RAISE EXCEPTION 'MINI_ATTEMPT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER wechat_binding_history BEFORE UPDATE OR DELETE ON wechat_binding FOR EACH ROW EXECUTE FUNCTION preserve_wechat_history();
CREATE TRIGGER invitation_history BEFORE UPDATE OR DELETE ON invitation FOR EACH ROW EXECUTE FUNCTION preserve_wechat_history();
CREATE TRIGGER mini_session_history BEFORE UPDATE OR DELETE ON mini_session FOR EACH ROW EXECUTE FUNCTION preserve_wechat_history();
CREATE TRIGGER mini_attempt_history BEFORE UPDATE OR DELETE ON mini_auth_attempt FOR EACH ROW EXECUTE FUNCTION preserve_wechat_history();
CREATE FUNCTION validate_wechat_links() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
 IF TG_TABLE_NAME='mini_auth_attempt' THEN
  IF NEW.state='SUCCEEDED' AND NOT EXISTS(SELECT 1 FROM mini_session s WHERE s.id=NEW.session_id AND s.code_hmac=NEW.code_hmac) THEN
   RAISE EXCEPTION 'MINI_ATTEMPT_SESSION_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NULL;
 ELSIF TG_TABLE_NAME='invitation' THEN
  IF NEW.consumed_binding_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM wechat_binding b WHERE b.id=NEW.consumed_binding_id AND b.staff_id=NEW.staff_id) THEN
   RAISE EXCEPTION 'INVITATION_BINDING_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NULL;
 ELSIF TG_TABLE_NAME='wechat_binding' THEN target:=NEW.id;
 ELSE target:=NEW.binding_id;
 END IF;
 IF EXISTS(SELECT 1 FROM mini_session s JOIN wechat_binding b ON b.id=s.binding_id WHERE b.id=target AND
  (s.openid_hmac<>b.openid_hmac OR (b.revoked_at IS NOT NULL AND s.revoked_at IS NULL))) THEN
  RAISE EXCEPTION 'MINI_BINDING_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wechat_binding_consistency AFTER INSERT OR UPDATE ON wechat_binding DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_wechat_links();
CREATE CONSTRAINT TRIGGER mini_session_consistency AFTER INSERT OR UPDATE ON mini_session DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_wechat_links();
CREATE CONSTRAINT TRIGGER invitation_consistency AFTER INSERT OR UPDATE ON invitation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_wechat_links();
CREATE CONSTRAINT TRIGGER mini_attempt_consistency AFTER INSERT OR UPDATE ON mini_auth_attempt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_wechat_links();

-- A new live child must serialize with revocation on the same binding. Touching
-- the row also creates a write conflict for a stale REPEATABLE READ snapshot;
-- a row lock alone would not make that snapshot see a newly committed session.
-- Do not take this parent lock for ordinary session updates/revocation: existing
-- bound identities are immutable, and revoke/logout must not reverse the API's
-- staff -> binding -> existing-session lock order.
CREATE FUNCTION serialize_mini_binding_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.binding_id IS NOT NULL AND NEW.revoked_at IS NULL AND
    (TG_OP='INSERT' OR OLD.purpose='BIND') THEN
  UPDATE wechat_binding SET version=version WHERE id=NEW.binding_id;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER mini_session_binding_serialization BEFORE INSERT OR UPDATE ON mini_session
 FOR EACH ROW EXECUTE FUNCTION serialize_mini_binding_reference();
