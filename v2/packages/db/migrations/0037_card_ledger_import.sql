ALTER TABLE card_batch DROP CONSTRAINT card_batch_source_check;
ALTER TABLE card_batch
  ADD COLUMN import_fingerprint text UNIQUE,
  ADD COLUMN imported_issuer_name text,
  ADD COLUMN imported_withdrawn_rooms text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT card_batch_source_check CHECK (
    (source = 'MANUAL' AND import_fingerprint IS NULL AND imported_issuer_name IS NULL)
    OR (source = 'IMPORT' AND import_fingerprint IS NOT NULL AND imported_issuer_name IS NOT NULL)
  );

CREATE TABLE card_ledger_import_preview (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES staff(id),
  file_hash text NOT NULL,
  payload_encrypted jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX card_ledger_import_preview_expiry ON card_ledger_import_preview (expires_at);
