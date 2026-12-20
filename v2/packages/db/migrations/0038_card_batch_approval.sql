ALTER TABLE card_batch
  ADD COLUMN approval_inbox_id uuid REFERENCES approval_inbox(id),
  ADD COLUMN arrival_on date,
  ADD COLUMN departure_on date,
  ADD CONSTRAINT card_batch_planned_dates CHECK (arrival_on < departure_on);

CREATE INDEX card_batch_approval_inbox ON card_batch (approval_inbox_id, issued_at DESC)
  WHERE approval_inbox_id IS NOT NULL;
