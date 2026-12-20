ALTER TABLE approval_inbox
  ADD COLUMN effective_total integer CHECK (effective_total >= 0),
  ADD COLUMN registered_count integer DEFAULT 0 CHECK (registered_count >= 0),
  ADD COLUMN closed_at timestamptz;

-- 有加密名单时要等应用按有效修订回填，原始行数可能包含已移除的访客。
UPDATE approval_inbox i SET effective_total = r.total
FROM (SELECT source_revision_id, count(*)::int AS total
      FROM approval_row_map GROUP BY source_revision_id) r
WHERE i.source_revision_id = r.source_revision_id AND i.normalized_revision_id IS NULL;

CREATE FUNCTION approval_registered_count(inbox uuid) RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN count(*) = count(headcount) THEN coalesce(sum(headcount), 0)::int END
  FROM card_batch WHERE approval_inbox_id = inbox
$$;

UPDATE approval_inbox i SET registered_count = approval_registered_count(i.id)
WHERE EXISTS (SELECT 1 FROM card_batch b WHERE b.approval_inbox_id = i.id);

CREATE FUNCTION refresh_approval_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_id uuid;
  current_id uuid;
  target uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN previous_id := OLD.approval_inbox_id; END IF;
  IF TG_OP <> 'DELETE' THEN current_id := NEW.approval_inbox_id; END IF;
  IF previous_id IS NULL AND current_id IS NULL THEN RETURN NULL; END IF;
  -- 同一审批的不同批次可能同时改人数，等待前一笔提交后再汇总。
  FOR target IN SELECT id FROM approval_inbox WHERE id IN (previous_id, current_id)
                ORDER BY id FOR NO KEY UPDATE LOOP
    UPDATE approval_inbox SET registered_count = approval_registered_count(target) WHERE id = target;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER card_batch_registration
AFTER INSERT OR DELETE OR UPDATE OF approval_inbox_id, headcount ON card_batch
FOR EACH ROW EXECUTE FUNCTION refresh_approval_registration();

CREATE INDEX approval_inbox_scope_page ON approval_inbox (scope_id, id);
CREATE INDEX approval_inbox_missing_total ON approval_inbox (scope_id, id)
  WHERE effective_total IS NULL AND normalized_revision_id IS NOT NULL;
CREATE INDEX approval_correction_latest ON approval_correction_draft (inbox_id, updated_at DESC, id DESC)
  WHERE consumed_at IS NULL AND version > 1;
