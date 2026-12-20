-- IAM-04 / INV-G: retain a revoked session credential solely to replay its logout receipt.
-- Authentication must reject revoked rows for every operation other than logout.
ALTER TABLE session ADD COLUMN revoked_at timestamptz;
