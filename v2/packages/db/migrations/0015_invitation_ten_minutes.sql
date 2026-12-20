-- HK-02: new invitations last exactly ten minutes, using one database timestamp.
-- Original expiry/consumption facts stay immutable. Revoke old pending policy
-- versions instead of changing their expiry or weakening the history trigger.
WITH revoked AS (
 UPDATE invitation SET revoked_at=clock_timestamp()
 WHERE consumed_at IS NULL AND revoked_at IS NULL
   AND expires_at-created_at<>interval '10 minutes'
 RETURNING id,created_at,expires_at,revoked_at
)
INSERT INTO audit_event(actor_id,action,entity_type,entity_id,before_after,request_id)
 SELECT NULL,'wechat.invitation.policy_revoked','invitation',id::text,
   jsonb_build_object(
     'before',jsonb_build_object('createdAt',created_at,'expiresAt',expires_at,'revokedAt',NULL),
     'after',jsonb_build_object('revokedAt',revoked_at,'reason','INVITATION_LIFETIME_CHANGED')),
   'migration:0015_invitation_ten_minutes'
 FROM revoked;
-- Flush deferred invitation references before ALTER TABLE; do not disable them.
SET CONSTRAINTS invitation_consistency IMMEDIATE;
ALTER TABLE invitation ADD CONSTRAINT invitation_active_ten_minutes
 CHECK(consumed_at IS NOT NULL OR revoked_at IS NOT NULL OR expires_at-created_at=interval '10 minutes');
CREATE OR REPLACE FUNCTION enforce_invitation_lifetime() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.expires_at-NEW.created_at<>interval '10 minutes' THEN
  RAISE EXCEPTION 'WECHAT_INVITATION_LIFETIME' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER invitation_insert_lifetime BEFORE INSERT ON invitation
 FOR EACH ROW EXECUTE FUNCTION enforce_invitation_lifetime();
SET CONSTRAINTS invitation_consistency DEFERRED;
