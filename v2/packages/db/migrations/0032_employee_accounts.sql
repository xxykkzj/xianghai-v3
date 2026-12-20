-- Formal credentials are database managed; the UAT-only credential file stays independent.
CREATE TABLE employee_account (
  staff_id uuid PRIMARY KEY REFERENCES staff(id),
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  password_salt text NOT NULL CHECK (password_salt ~ '^[a-f0-9]{32}$'),
  password_hash text NOT NULL CHECK (password_hash ~ '^[a-f0-9]{64}$'),
  must_change_password boolean NOT NULL DEFAULT true,
  display_key text UNIQUE CHECK (length(display_key) BETWEEN 1 AND 40),
  profile_completed boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT profile_completed OR display_key IS NOT NULL)
);
CREATE TABLE account_rate (
  bucket text PRIMARY KEY CHECK (length(bucket) BETWEEN 1 AND 120),
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0)
);
-- Revocation also covers old UAT, DingTalk and mini-program sessions. Re-enable never revives them.
CREATE FUNCTION revoke_employee_sessions(target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE session SET revoked_at = clock_timestamp() WHERE staff_id = target AND revoked_at IS NULL;
  UPDATE mini_session SET revoked_at = clock_timestamp()
    WHERE binding_id IN (SELECT id FROM wechat_binding WHERE staff_id = target) AND revoked_at IS NULL;
END;
$$;
CREATE FUNCTION revoke_disabled_employee() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'DISABLED' AND OLD.status <> NEW.status THEN
    PERFORM revoke_employee_sessions(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER staff_disable_sessions AFTER UPDATE OF status ON staff
  FOR EACH ROW EXECUTE FUNCTION revoke_disabled_employee();
CREATE FUNCTION revoke_changed_password() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.password_hash <> NEW.password_hash OR OLD.password_salt <> NEW.password_salt THEN
    PERFORM revoke_employee_sessions(NEW.staff_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER account_password_sessions AFTER UPDATE OF password_hash, password_salt ON employee_account
  FOR EACH ROW EXECUTE FUNCTION revoke_changed_password();
