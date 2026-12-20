-- Stable people, protected drafts, append-only history and date-bound occupancy.
-- Keep previous migrations immutable.
CREATE FUNCTION finite_stay_range(value daterange) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT NOT isempty(value) AND NOT lower_inf(value) AND NOT upper_inf(value)
    AND lower_inc(value) AND NOT upper_inc(value) AND isfinite(lower(value)) AND isfinite(upper(value));
$$;
CREATE FUNCTION protected_envelope(value jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(value)='object' THEN coalesce(true
    AND value ?& ARRAY['algorithm','keyVersion','nonce','ciphertext','tag']
    AND value - ARRAY['algorithm','keyVersion','nonce','ciphertext','tag'] = '{}'::jsonb
    AND jsonb_typeof(value->'algorithm')='string'
    AND jsonb_typeof(value->'keyVersion')='string'
    AND jsonb_typeof(value->'nonce')='string'
    AND jsonb_typeof(value->'ciphertext')='string'
    AND jsonb_typeof(value->'tag')='string'
    AND value->>'algorithm'='AES-256-GCM'
    AND value->>'keyVersion' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
    AND value->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
    AND value->>'tag' ~ '^[A-Za-z0-9_-]{22}$'
    AND value->>'ciphertext' ~ '^[A-Za-z0-9_-]+$', false) ELSE false END;
$$;
CREATE TABLE person (
  id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  gender text CHECK(gender IN ('MALE','FEMALE')), phone text CHECK(length(phone)<=40),
  version integer NOT NULL DEFAULT 1 CHECK(version>0), archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE person_identity (
  person_id uuid PRIMARY KEY REFERENCES person(id),
  doc_type text NOT NULL CHECK(doc_type IN ('CN_ID','PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT')),
  number_encrypted jsonb NOT NULL CHECK(protected_envelope(number_encrypted) AND octet_length(number_encrypted::text)<=4096),
  number_hmac text NOT NULL UNIQUE CHECK(number_hmac ~ '^[A-Za-z0-9_-]{43}$'),
  masked text NOT NULL CHECK(length(masked) BETWEEN 1 AND 64 AND (position('*' in masked)>0 OR masked='[已隐藏]')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE blacklist_entry (
  id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100), dharma_name text,
  number_hmac text CHECK(number_hmac ~ '^[A-Za-z0-9_-]{43}$'), phone text CHECK(length(phone)<=40),
  reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500), active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES staff(id), version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX blacklist_identity_idx ON blacklist_entry(number_hmac) WHERE active;
CREATE INDEX blacklist_name_phone_idx ON blacklist_entry(name,phone) WHERE active;
CREATE TABLE reservation (
  id uuid PRIMARY KEY, reference text NOT NULL UNIQUE CHECK(length(reference) BETWEEN 1 AND 100),
  source text NOT NULL CHECK(source IN ('DINGTALK','FRONT_DESK','WALK_IN','TEAM')),
  mode text NOT NULL CHECK(mode IN ('PERSON','ROOM_BLOCK')),
  during daterange NOT NULL CHECK(finite_stay_range(during)),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','PARTIALLY_CANCELLED','CANCELLED')),
  contact jsonb CHECK(jsonb_typeof(contact)='object'), referrer text CHECK(length(referrer)<=100),
  remarks text NOT NULL DEFAULT '' CHECK(length(remarks)<=2000), created_by uuid REFERENCES staff(id),
  last_cancellation_event_id uuid, version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE reservation_event (
  id uuid PRIMARY KEY, reservation_id uuid NOT NULL REFERENCES reservation(id),
  type text NOT NULL CHECK(length(type) BETWEEN 1 AND 100), actor_id uuid REFERENCES staff(id),
  details jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object'),
  occurred_at timestamptz NOT NULL DEFAULT now(), recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,reservation_id)
);
ALTER TABLE reservation ADD CONSTRAINT reservation_cancel_event_fk
  FOREIGN KEY(last_cancellation_event_id,id) REFERENCES reservation_event(id,reservation_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE reservation_member (
  id uuid PRIMARY KEY, reservation_id uuid NOT NULL REFERENCES reservation(id), person_id uuid NOT NULL REFERENCES person(id),
  name_snapshot text NOT NULL CHECK(length(name_snapshot) BETWEEN 1 AND 100),
  gender_snapshot text CHECK(gender_snapshot IN ('MALE','FEMALE')), phone_snapshot text CHECK(length(phone_snapshot)<=40),
  document_type_snapshot text CHECK(document_type_snapshot IN ('CN_ID','PASSPORT','HK_MACAO_PERMIT','TAIWAN_PERMIT')),
  document_masked_snapshot text CHECK(length(document_masked_snapshot)<=64 AND (position('*' in document_masked_snapshot)>0 OR document_masked_snapshot='[已隐藏]')),
  during daterange NOT NULL CHECK(finite_stay_range(during)),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','CANCELLED','REMOVED')),
  cancellation_event_id uuid, blacklist_entry_id uuid REFERENCES blacklist_entry(id),
  blacklist_override_by uuid REFERENCES staff(id), blacklist_override_reason text,
  blacklist_override_match_ids uuid[] NOT NULL DEFAULT '{}' CHECK(array_position(blacklist_override_match_ids,NULL) IS NULL),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(reservation_id,person_id), UNIQUE(id,reservation_id,person_id),
  FOREIGN KEY(cancellation_event_id,reservation_id) REFERENCES reservation_event(id,reservation_id) DEFERRABLE INITIALLY DEFERRED,
  CHECK((blacklist_override_by IS NULL AND blacklist_override_reason IS NULL)
    OR (blacklist_override_by IS NOT NULL AND blacklist_override_reason IS NOT NULL AND length(btrim(blacklist_override_reason)) BETWEEN 1 AND 500)),
  CHECK(status<>'CANCELLED' OR cancellation_event_id IS NOT NULL),
  CHECK((document_type_snapshot IS NULL)=(document_masked_snapshot IS NULL))
);
CREATE INDEX reservation_member_person_idx ON reservation_member(person_id,reservation_id);
CREATE TABLE reservation_draft (
  id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES staff(id),
  payload_encrypted jsonb NOT NULL CHECK(protected_envelope(payload_encrypted) AND octet_length(payload_encrypted::text)<=3145728),
  reservation_id uuid REFERENCES reservation(id), reservation_version integer CHECK(reservation_version>0),
  CHECK(reservation_id IS NOT NULL OR reservation_version IS NULL), version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservation_draft_owner_idx ON reservation_draft(actor_id,updated_at);
CREATE TABLE room_stay (
  id uuid PRIMARY KEY, reservation_id uuid NOT NULL REFERENCES reservation(id), room_id uuid NOT NULL REFERENCES room(id),
  during daterange NOT NULL,
  status text NOT NULL DEFAULT 'RESERVED' CHECK(status IN ('RESERVED','IN_HOUSE','CHECKED_OUT','CANCELLED','UNUSED','REPLACED','MOVED')),
  active boolean GENERATED ALWAYS AS (status IN ('RESERVED','IN_HOUSE')) STORED,
  exclusive boolean NOT NULL, gender_key text NOT NULL CHECK(gender_key IN ('MALE','FEMALE')),
  previous_stay_id uuid REFERENCES room_stay(id),
  release_kind text CHECK(release_kind IN ('CANCELLED','UNUSED','REPLACED','MOVED','CHECKED_OUT','NO_SHOW')),
  release_reason text CHECK(length(release_reason) BETWEEN 1 AND 500), cancellation_event_id uuid,
  actual_check_in_at timestamptz, actual_check_out_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,room_id), UNIQUE(id,reservation_id,room_id),
  FOREIGN KEY(cancellation_event_id,reservation_id) REFERENCES reservation_event(id,reservation_id) DEFERRABLE INITIALLY DEFERRED,
  CHECK(NOT active OR finite_stay_range(during)),
  CHECK(isempty(during) OR finite_stay_range(during)),
  CHECK(status<>'CANCELLED' OR cancellation_event_id IS NOT NULL),
  CHECK(actual_check_out_at IS NULL OR (actual_check_in_at IS NOT NULL AND actual_check_out_at>=actual_check_in_at)),
  CHECK(status<>'IN_HOUSE' OR (actual_check_in_at IS NOT NULL AND actual_check_out_at IS NULL)),
  CONSTRAINT room_stay_gender_excl EXCLUDE USING gist(room_id WITH =,during WITH &&,gender_key WITH <>) WHERE(active)
);
CREATE INDEX room_stay_reservation_idx ON room_stay(reservation_id,id);
CREATE INDEX room_stay_room_idx ON room_stay(room_id,id);
CREATE TABLE room_stay_occupant (
  id uuid PRIMARY KEY, room_stay_id uuid NOT NULL, reservation_id uuid NOT NULL, member_id uuid NOT NULL,
  person_id uuid NOT NULL, room_id uuid NOT NULL, bed_id uuid NOT NULL,
  during daterange NOT NULL, active boolean NOT NULL DEFAULT true,
  actual_check_in_at timestamptz, actual_check_out_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(room_stay_id,reservation_id,room_id) REFERENCES room_stay(id,reservation_id,room_id),
  FOREIGN KEY(member_id,reservation_id,person_id) REFERENCES reservation_member(id,reservation_id,person_id),
  FOREIGN KEY(bed_id,room_id) REFERENCES bed(id,room_id),
  UNIQUE(id,room_stay_id,room_id,bed_id), UNIQUE(id,person_id), UNIQUE(room_stay_id,member_id),
  CHECK(NOT active OR finite_stay_range(during)), CHECK(isempty(during) OR finite_stay_range(during)),
  CHECK(actual_check_out_at IS NULL OR (actual_check_in_at IS NOT NULL AND actual_check_out_at>=actual_check_in_at)),
  CONSTRAINT occupant_bed_excl EXCLUDE USING gist(bed_id WITH =,during WITH &&) WHERE(active)
);
CREATE INDEX occupant_room_stay_idx ON room_stay_occupant(room_stay_id,id);
CREATE INDEX occupant_member_idx ON room_stay_occupant(member_id,id);
CREATE INDEX occupant_person_idx ON room_stay_occupant(person_id,id);
CREATE TABLE bed_hold (
  id uuid PRIMARY KEY, room_stay_id uuid NOT NULL, room_id uuid NOT NULL, bed_id uuid NOT NULL,
  occupant_id uuid, during daterange NOT NULL, active boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(room_stay_id,room_id) REFERENCES room_stay(id,room_id),
  FOREIGN KEY(bed_id,room_id) REFERENCES bed(id,room_id),
  FOREIGN KEY(occupant_id,room_stay_id,room_id,bed_id) REFERENCES room_stay_occupant(id,room_stay_id,room_id,bed_id),
  CHECK(NOT active OR finite_stay_range(during)), CHECK(isempty(during) OR finite_stay_range(during)),
  CONSTRAINT bed_hold_overlap_excl EXCLUDE USING gist(bed_id WITH =,during WITH &&) WHERE(active)
);
CREATE INDEX bed_hold_stay_idx ON bed_hold(room_stay_id,id);
CREATE UNIQUE INDEX active_bed_hold_occupant_idx ON bed_hold(occupant_id) WHERE(active AND occupant_id IS NOT NULL);
CREATE TABLE person_hold (
  id uuid PRIMARY KEY, occupant_id uuid NOT NULL, person_id uuid NOT NULL,
  during daterange NOT NULL, active boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(occupant_id,person_id) REFERENCES room_stay_occupant(id,person_id),
  CHECK(NOT active OR finite_stay_range(during)), CHECK(isempty(during) OR finite_stay_range(during)),
  CONSTRAINT person_hold_overlap_excl EXCLUDE USING gist(person_id WITH =,during WITH &&) WHERE(active)
);
CREATE UNIQUE INDEX active_person_hold_occupant_idx ON person_hold(occupant_id) WHERE(active);
CREATE TABLE stay_event (
  id uuid PRIMARY KEY, room_stay_id uuid NOT NULL REFERENCES room_stay(id), reservation_event_id uuid REFERENCES reservation_event(id),
  type text NOT NULL CHECK(length(type) BETWEEN 1 AND 100), actor_id uuid REFERENCES staff(id),
  details jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object'),
  occurred_at timestamptz NOT NULL DEFAULT now(), recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE key_card (
  id uuid PRIMARY KEY, room_stay_id uuid NOT NULL, room_id uuid NOT NULL, lock_code_snapshot text,
  valid tstzrange NOT NULL CHECK(NOT isempty(valid) AND NOT lower_inf(valid) AND NOT upper_inf(valid) AND isfinite(lower(valid)) AND isfinite(upper(valid))),
  issue_kind text NOT NULL CHECK(issue_kind IN ('NEW','COPY')), source text NOT NULL CHECK(source IN ('MANUAL','DEVICE')),
  state text NOT NULL DEFAULT 'ISSUED' CHECK(state IN ('ISSUED','RETURNED','REVOKED','LOST')), serial text,
  issued_by uuid REFERENCES staff(id), issued_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK(version>0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(room_stay_id,room_id) REFERENCES room_stay(id,room_id)
);
CREATE INDEX key_card_stay_idx ON key_card(room_stay_id,id);
CREATE TABLE key_card_event (
  id uuid PRIMARY KEY, key_card_id uuid NOT NULL REFERENCES key_card(id), type text NOT NULL CHECK(length(type) BETWEEN 1 AND 100),
  actor_id uuid REFERENCES staff(id), details jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object'),
  occurred_at timestamptz NOT NULL DEFAULT now(), recorded_at timestamptz NOT NULL DEFAULT now()
);

-- Actual unreturned PERSON stays are separate from their finite planned hold ranges.
CREATE UNIQUE INDEX occupant_open_bed_idx ON room_stay_occupant(bed_id)
  WHERE active AND actual_check_in_at IS NOT NULL AND actual_check_out_at IS NULL;
CREATE UNIQUE INDEX occupant_open_person_idx ON room_stay_occupant(person_id)
  WHERE active AND actual_check_in_at IS NOT NULL AND actual_check_out_at IS NULL;

CREATE FUNCTION occupancy_rooms(table_name text, before_row jsonb, after_row jsonb) RETURNS SETOF uuid LANGUAGE plpgsql AS $$
DECLARE ids uuid[];
BEGIN
  IF table_name IN ('room','building','floor','room_type','reservation','reservation_member','person') THEN
    ids := ARRAY[(before_row->>'id')::uuid,(after_row->>'id')::uuid];
  END IF;
  IF table_name='room' THEN RETURN QUERY SELECT DISTINCT unnest(ids);
  ELSIF table_name IN ('bed','room_closure','room_stay','room_stay_occupant','bed_hold','key_card') THEN
    RETURN QUERY SELECT DISTINCT unnest(ARRAY[(before_row->>'room_id')::uuid,(after_row->>'room_id')::uuid]);
  ELSIF table_name='person_hold' THEN
    RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE id=ANY(ARRAY[(before_row->>'occupant_id')::uuid,(after_row->>'occupant_id')::uuid]);
  ELSIF table_name='reservation' THEN RETURN QUERY SELECT room_id FROM room_stay WHERE reservation_id=ANY(ids);
  ELSIF table_name='reservation_member' THEN RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE member_id=ANY(ids);
  ELSIF table_name='person' THEN RETURN QUERY SELECT room_id FROM room_stay_occupant WHERE person_id=ANY(ids);
  ELSIF table_name='building' THEN RETURN QUERY SELECT id FROM room WHERE building_id=ANY(ids);
  ELSIF table_name='floor' THEN RETURN QUERY SELECT id FROM room WHERE floor_id=ANY(ids);
  ELSIF table_name='room_type' THEN RETURN QUERY SELECT id FROM room WHERE room_type_id=ANY(ids);
  END IF;
END;
$$;
-- Touching the MVCC row (without changing the public optimistic version) gives
-- REPEATABLE READ a write-conflict, not a stale-snapshot validation escape.
-- Application commands still acquire all rooms in sorted order before child DML.
CREATE FUNCTION occupancy_touch_rooms() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  FOR target IN SELECT DISTINCT x FROM occupancy_rooms(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) x WHERE x IS NOT NULL ORDER BY x LOOP
    UPDATE room SET version=version WHERE id=target;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION occupancy_validate_room(target uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE current_room room%ROWTYPE; policy text;
BEGIN
  SELECT * INTO current_room FROM room WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(current_room.gender_policy,gender_policy) INTO policy FROM room_type WHERE id=current_room.room_type_id;
  IF EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND active) THEN
    IF current_room.kind<>'GUEST' OR current_room.archived_at IS NOT NULL OR EXISTS(
      SELECT 1 FROM building b JOIN floor f ON f.building_id=b.id WHERE f.id=current_room.floor_id AND (b.archived_at IS NOT NULL OR f.archived_at IS NOT NULL)
    ) OR EXISTS(SELECT 1 FROM room_type WHERE id=current_room.room_type_id AND archived_at IS NOT NULL) THEN
      RAISE EXCEPTION 'ROOM_NOT_LODGING' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM room_stay WHERE room_id=target AND active AND policy<>'ANY' AND gender_key<>policy) THEN
      RAISE EXCEPTION 'ROOM_GENDER_CONFLICT' USING ERRCODE='23514';
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id
    WHERE s.room_id=target AND ((r.mode='ROOM_BLOCK' AND (NOT s.exclusive OR EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id)))
      OR (s.active AND (NOT s.during <@ r.during OR r.status='CANCELLED' OR (r.status='PARTIALLY_CANCELLED' AND s.status='RESERVED'))))) THEN
    RAISE EXCEPTION 'STAY_RESERVATION_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN room_closure c ON c.room_id=s.room_id AND c.active
    WHERE s.room_id=target AND s.active AND s.during && c.during) THEN
    RAISE EXCEPTION 'ROOM_CLOSURE_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bed_hold h JOIN room_stay s ON s.id=h.room_stay_id WHERE h.room_id=target AND h.active AND NOT s.active)
    OR EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id WHERE o.room_id=target AND o.active AND NOT s.active)
    OR EXISTS(SELECT 1 FROM person_hold h JOIN room_stay_occupant o ON o.id=h.occupant_id WHERE o.room_id=target AND h.active AND NOT o.active) THEN
    RAISE EXCEPTION 'HOLD_STATE_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM bed_hold h JOIN bed b ON b.id=h.bed_id WHERE h.room_id=target AND h.active AND NOT b.active)
    OR EXISTS(SELECT 1 FROM room_stay_occupant o JOIN bed b ON b.id=o.bed_id WHERE o.room_id=target AND o.active AND NOT b.active) THEN
    RAISE EXCEPTION 'INACTIVE_BED_HELD' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s WHERE s.room_id=target AND s.active AND s.exclusive AND (
    EXISTS(SELECT 1 FROM bed b WHERE b.room_id=target AND b.active AND NOT EXISTS(
      SELECT 1 FROM bed_hold h WHERE h.room_stay_id=s.id AND h.bed_id=b.id AND h.active AND h.during=s.during AND h.occupant_id IS NULL))
    OR EXISTS(SELECT 1 FROM bed_hold h WHERE h.room_stay_id=s.id AND h.active AND (h.during<>s.during OR h.occupant_id IS NOT NULL)))) THEN
    RAISE EXCEPTION 'EXCLUSIVE_BED_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN reservation r ON r.id=s.reservation_id WHERE s.room_id=target AND s.active AND r.mode='PERSON'
    AND NOT EXISTS(SELECT 1 FROM room_stay_occupant WHERE room_stay_id=s.id AND active)) THEN
    RAISE EXCEPTION 'PERSON_STAY_REQUIRES_OCCUPANT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id
    JOIN reservation_member m ON m.id=o.member_id JOIN reservation r ON r.id=s.reservation_id JOIN person p ON p.id=o.person_id
    WHERE o.room_id=target AND (r.mode<>'PERSON' OR (o.active AND (m.status<>'ACTIVE' OR p.archived_at IS NOT NULL
      OR m.gender_snapshot IS DISTINCT FROM s.gender_key OR NOT o.during <@ s.during OR NOT o.during <@ m.during)))) THEN
    RAISE EXCEPTION 'OCCUPANT_MEMBERSHIP_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o WHERE o.room_id=target AND o.active AND NOT EXISTS(
      SELECT 1 FROM person_hold h WHERE h.occupant_id=o.id AND h.active AND h.during=o.during))
    OR EXISTS(SELECT 1 FROM person_hold h JOIN room_stay_occupant o ON o.id=h.occupant_id WHERE o.room_id=target AND h.active AND h.during<>o.during) THEN
    RAISE EXCEPTION 'PERSON_HOLD_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay_occupant o JOIN room_stay s ON s.id=o.room_stay_id WHERE o.room_id=target AND o.active AND NOT s.exclusive
    AND NOT EXISTS(SELECT 1 FROM bed_hold h WHERE h.occupant_id=o.id AND h.active AND h.during=o.during))
    OR EXISTS(SELECT 1 FROM bed_hold h JOIN room_stay s ON s.id=h.room_stay_id LEFT JOIN room_stay_occupant o ON o.id=h.occupant_id
      WHERE h.room_id=target AND h.active AND NOT s.exclusive AND (o.id IS NULL OR NOT o.active OR h.during<>o.during)) THEN
    RAISE EXCEPTION 'SHARED_BED_COVERAGE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay a JOIN room_stay b ON b.room_id=a.room_id AND b.id>a.id
    WHERE a.room_id=target AND a.status='IN_HOUSE' AND b.status='IN_HOUSE'
      AND (a.exclusive OR b.exclusive OR a.gender_key<>b.gender_key)) THEN
    RAISE EXCEPTION 'ACTUAL_ROOM_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM room_stay s JOIN key_card k ON k.room_stay_id=s.id
    WHERE s.room_id=target AND s.status IN ('CANCELLED','UNUSED','REPLACED','MOVED') AND k.state IN ('ISSUED','LOST')) THEN
    RAISE EXCEPTION 'CARD_RETURN_REQUIRED' USING ERRCODE='23514';
  END IF;
END;
$$;
CREATE FUNCTION occupancy_check_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  FOR target IN SELECT DISTINCT x FROM occupancy_rooms(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) x WHERE x IS NOT NULL ORDER BY x LOOP
    PERFORM occupancy_validate_room(target);
  END LOOP;
  RETURN NULL;
END;
$$;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['building','floor','room_type','bed','room_closure','reservation','reservation_member','person','room_stay','room_stay_occupant','bed_hold','person_hold','key_card'] LOOP
    EXECUTE format('CREATE TRIGGER occupancy_touch BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION occupancy_touch_rooms()',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['room','building','floor','room_type','bed','room_closure','reservation','reservation_member','person','room_stay','room_stay_occupant','bed_hold','person_hold','key_card'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER occupancy_integrity AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION occupancy_check_consistency()',table_name);
  END LOOP;
END;
$$;
CREATE FUNCTION reject_stay_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'HISTORY_APPEND_ONLY' USING ERRCODE='23514';
END;
$$;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['reservation_event','stay_event','key_card_event'] LOOP
    EXECUTE format('CREATE TRIGGER event_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_stay_history_mutation()',table_name);
    EXECUTE format('CREATE TRIGGER event_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_stay_history_mutation()',table_name);
  END LOOP;
END;
$$;
CREATE FUNCTION preserve_stay_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'STAY_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  IF NEW.room_id<>OLD.room_id OR NEW.reservation_id<>OLD.reservation_id OR NEW.previous_stay_id IS DISTINCT FROM OLD.previous_stay_id THEN
    RAISE EXCEPTION 'STAY_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF OLD.status='RESERVED' AND NEW.during<>OLD.during AND EXISTS(SELECT 1 FROM key_card WHERE room_stay_id=OLD.id AND state IN ('ISSUED','LOST')) THEN
    RAISE EXCEPTION 'CARD_RETURN_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stay_identity BEFORE UPDATE OR DELETE ON room_stay FOR EACH ROW EXECUTE FUNCTION preserve_stay_identity();

-- End old segments and append replacements: identifiers must not move history.
CREATE FUNCTION preserve_occupant_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'OCCUPANT_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  IF (NEW.room_stay_id,NEW.reservation_id,NEW.member_id,NEW.person_id,NEW.room_id,NEW.bed_id)
    IS DISTINCT FROM (OLD.room_stay_id,OLD.reservation_id,OLD.member_id,OLD.person_id,OLD.room_id,OLD.bed_id) THEN
    RAISE EXCEPTION 'OCCUPANT_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER occupant_identity BEFORE UPDATE OR DELETE ON room_stay_occupant FOR EACH ROW EXECUTE FUNCTION preserve_occupant_identity();
CREATE FUNCTION preserve_card_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CARD_HISTORY_REQUIRED' USING ERRCODE='23514'; END IF;
  IF (NEW.room_stay_id,NEW.room_id) IS DISTINCT FROM (OLD.room_stay_id,OLD.room_id) THEN
    RAISE EXCEPTION 'CARD_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER card_identity BEFORE UPDATE OR DELETE ON key_card FOR EACH ROW EXECUTE FUNCTION preserve_card_identity();
CREATE FUNCTION preserve_reservation_mode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.mode<>OLD.mode AND EXISTS(SELECT 1 FROM room_stay WHERE reservation_id=OLD.id) THEN
    RAISE EXCEPTION 'RESERVATION_MODE_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reservation_mode BEFORE UPDATE ON reservation FOR EACH ROW EXECUTE FUNCTION preserve_reservation_mode();
