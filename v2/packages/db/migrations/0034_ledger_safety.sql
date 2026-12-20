ALTER TABLE card_batch ADD COLUMN manual_fallback boolean NOT NULL DEFAULT false;

ALTER TABLE card_batch_room ADD COLUMN removal_reason_event_id uuid
  REFERENCES audit_event(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE card_batch_room ADD CONSTRAINT card_batch_room_protected_removal
  CHECK (removed_at IS NULL OR (removal_reason_event_id IS NOT NULL AND
    removal_reason = '操作理由已受保护保存，请按业务事件核对。')) NOT VALID;

CREATE INDEX card_batch_printed_lookup ON card_batch_number(printed_number)
  WHERE printed_number IS NOT NULL;

UPDATE card_batch b SET needs_review = EXISTS (
  SELECT 1 FROM card_batch_room l WHERE l.batch_id = b.id AND l.removed_at IS NULL AND l.stay_id IS NULL
) WHERE b.needs_review;
