-- NTF-01/02: retain every configured employee when their current corporate identity is unavailable.
-- Existing identity snapshots, successful outcomes, target coverage and FK constraints remain unchanged.
ALTER TABLE notification_recipient
 ALTER COLUMN identity_id DROP NOT NULL,
 ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE notification_recipient
 ADD CONSTRAINT notification_recipient_identity_pair CHECK ((identity_id IS NULL) = (user_id IS NULL)),
 ADD CONSTRAINT notification_recipient_missing_identity CHECK (
  identity_id IS NOT NULL OR (outcome IN ('FORBIDDEN','INVALID') AND task_id IS NULL AND read IS NULL)
 );
