CREATE TABLE card_batch (
  id uuid PRIMARY KEY,
  recipient_name text NOT NULL CHECK (length(btrim(recipient_name)) BETWEEN 1 AND 100),
  headcount integer CHECK (headcount > 0),
  card_count integer NOT NULL CHECK (card_count > 0),
  expires_on date NOT NULL CHECK (isfinite(expires_on)),
  purpose text NOT NULL CHECK (purpose IN ('VISITOR','GUEST','GUEST_AND_LEADER')),
  team_name text NOT NULL CHECK (length(team_name) <= 200),
  remarks text NOT NULL CHECK (length(remarks) <= 2000),
  issued_by uuid NOT NULL REFERENCES staff(id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  returned_count integer NOT NULL DEFAULT 0 CHECK (returned_count BETWEEN 0 AND card_count),
  marked_disabled_in_lock boolean NOT NULL DEFAULT false,
  needs_review boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'MANUAL' CHECK (source = 'MANUAL')
);
CREATE INDEX card_batch_recent ON card_batch (issued_at DESC, id DESC);
CREATE INDEX card_batch_outstanding ON card_batch (expires_on, id) WHERE returned_count < card_count;

CREATE TABLE card_batch_room (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES card_batch(id),
  room_id uuid NOT NULL REFERENCES room(id),
  stay_id uuid UNIQUE,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by uuid REFERENCES staff(id),
  removal_reason text,
  FOREIGN KEY (stay_id, room_id) REFERENCES room_stay(id, room_id),
  CHECK ((removed_at IS NULL AND removed_by IS NULL AND removal_reason IS NULL)
      OR (removed_at IS NOT NULL AND removed_at >= added_at AND removed_by IS NOT NULL
          AND removal_reason IS NOT NULL AND length(btrim(removal_reason)) BETWEEN 1 AND 500))
);
CREATE UNIQUE INDEX card_batch_current_room ON card_batch_room(batch_id, room_id) WHERE removed_at IS NULL;
CREATE INDEX card_batch_room_history ON card_batch_room(room_id, batch_id);

CREATE TABLE card_batch_number (
  batch_id uuid NOT NULL REFERENCES card_batch(id),
  position integer NOT NULL CHECK (position > 0),
  printed_number text CHECK (printed_number ~ '^NO[.][0-9]{6}$'),
  PRIMARY KEY (batch_id, position),
  UNIQUE (batch_id, printed_number)
);
