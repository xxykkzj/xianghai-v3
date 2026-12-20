-- Persistent, bounded login budgets. Contains no username, password, address or session token.
CREATE TABLE uat_password_rate (
  bucket text PRIMARY KEY CHECK (bucket = 'global' OR bucket = 'unknown' OR bucket ~ '^account:[a-f0-9]{64}$'),
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 100)
);
