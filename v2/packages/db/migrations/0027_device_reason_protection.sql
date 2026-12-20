-- Existing immutable move records keep their historical original hash and NULL reference.
-- New protected records bind their reason to an actual immutable audit event in the same transaction.
ALTER TABLE device_move_preparation ADD COLUMN reason_event_id uuid REFERENCES audit_event(id);
CREATE UNIQUE INDEX device_move_reason_event ON device_move_preparation(reason_event_id) WHERE reason_event_id IS NOT NULL;
-- preserve_device_move_fact compares all fields except consumed_at, so the new reference is immutable too.
