CREATE TABLE approval_stream_status (
  scope_id text PRIMARY KEY CHECK (length(scope_id) BETWEEN 1 AND 200),
  connected boolean NOT NULL,
  failure_reason text CHECK (length(failure_reason) BETWEEN 1 AND 100),
  last_event_at timestamptz,
  reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT connected OR failure_reason IS NULL)
);
