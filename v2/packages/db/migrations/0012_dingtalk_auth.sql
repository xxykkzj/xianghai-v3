-- IAM-01/04: corporate mapping is authoritative; no usable login secret is stored.
CREATE TABLE dingtalk_identity (
 id uuid PRIMARY KEY, corp_id text NOT NULL CHECK(length(corp_id) BETWEEN 1 AND 200),
 user_id text NOT NULL CHECK(length(user_id) BETWEEN 1 AND 200), staff_id uuid NOT NULL REFERENCES staff(id),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(corp_id,user_id), UNIQUE(corp_id,staff_id)
);
CREATE TABLE dingtalk_login_challenge (
 id uuid PRIMARY KEY, scope_id text NOT NULL CHECK(length(scope_id) BETWEEN 1 AND 200),
 flow text NOT NULL CHECK(flow IN('H5_SILENT','PC_OAUTH')),
 state_hash text NOT NULL UNIQUE CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 browser_hash text NOT NULL CHECK(browser_hash ~ '^[a-f0-9]{64}$'),
 redirect_uri text CHECK(length(redirect_uri)<=2048), created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL, consumed_at timestamptz,
 CHECK(expires_at>created_at),CHECK(consumed_at IS NULL OR consumed_at>=created_at)
);
CREATE TABLE dingtalk_login_attempt (
 id uuid PRIMARY KEY, challenge_id uuid NOT NULL UNIQUE REFERENCES dingtalk_login_challenge(id),
 code_hmac text NOT NULL UNIQUE CHECK(code_hmac ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN('PENDING','SUCCEEDED','FAILED')),
 staff_id uuid REFERENCES staff(id),session_id uuid UNIQUE REFERENCES session(id),
 failure_code text CHECK(failure_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
 created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,
 CHECK((state='PENDING')=(completed_at IS NULL)), CHECK(completed_at IS NULL OR completed_at>=created_at),
 CHECK((state='SUCCEEDED')=(session_id IS NOT NULL)),CHECK(state<>'SUCCEEDED' OR staff_id IS NOT NULL),
 CHECK((state='FAILED')=(failure_code IS NOT NULL))
);
CREATE FUNCTION preserve_dingtalk_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'DINGTALK_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='dingtalk_identity' THEN
  IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'DINGTALK_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='dingtalk_login_challenge' THEN
  IF (to_jsonb(NEW)-'consumed_at') IS DISTINCT FROM (to_jsonb(OLD)-'consumed_at') OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN
   RAISE EXCEPTION 'DINGTALK_CHALLENGE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 ELSE
  IF (NEW.id,NEW.challenge_id,NEW.code_hmac,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.challenge_id,OLD.code_hmac,OLD.created_at)
   OR (OLD.state<>'PENDING' AND NEW IS DISTINCT FROM OLD) THEN RAISE EXCEPTION 'DINGTALK_ATTEMPT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER dingtalk_identity_history BEFORE UPDATE OR DELETE ON dingtalk_identity FOR EACH ROW EXECUTE FUNCTION preserve_dingtalk_history();
CREATE TRIGGER dingtalk_challenge_history BEFORE UPDATE OR DELETE ON dingtalk_login_challenge FOR EACH ROW EXECUTE FUNCTION preserve_dingtalk_history();
CREATE TRIGGER dingtalk_attempt_history BEFORE UPDATE OR DELETE ON dingtalk_login_attempt FOR EACH ROW EXECUTE FUNCTION preserve_dingtalk_history();
CREATE FUNCTION check_dingtalk_attempt_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='session' THEN
  IF EXISTS(SELECT 1 FROM dingtalk_login_attempt WHERE session_id=NEW.id AND staff_id<>NEW.staff_id) THEN
   RAISE EXCEPTION 'DINGTALK_ATTEMPT_SESSION_MISMATCH' USING ERRCODE='23514'; END IF;
 ELSIF NEW.state='SUCCEEDED' THEN
  PERFORM 1 FROM session WHERE id=NEW.session_id AND staff_id=NEW.staff_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DINGTALK_ATTEMPT_SESSION_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER dingtalk_attempt_session BEFORE INSERT OR UPDATE ON dingtalk_login_attempt FOR EACH ROW EXECUTE FUNCTION check_dingtalk_attempt_session();
CREATE TRIGGER dingtalk_session_staff BEFORE UPDATE OF staff_id ON session FOR EACH ROW EXECUTE FUNCTION check_dingtalk_attempt_session();
