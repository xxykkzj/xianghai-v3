-- Inventory facts. Room state and room capacity are deliberately derived.
CREATE TABLE building (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
  key_mode text NOT NULL DEFAULT 'MANUAL' CHECK (key_mode IN ('NONE','MANUAL','DEVICE')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_asset (
  id uuid PRIMARY KEY,
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 24 AND 2097152
    AND substring(data FROM 1 FOR 8) = decode('89504e470d0a1a0a','hex')),
  digest text NOT NULL CHECK (digest = encode(sha256(data),'hex')),
  content_type text NOT NULL CHECK (content_type = 'image/png'),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 8192),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 8192),
  created_by uuid REFERENCES staff(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE floor (
  id uuid PRIMARY KEY,
  building_id uuid NOT NULL REFERENCES building(id),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
  sort_order integer NOT NULL DEFAULT 0,
  plan_asset_id uuid REFERENCES plan_asset(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (building_id,name),
  UNIQUE (id,building_id)
);

CREATE TABLE room_type (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
  default_bed_count integer NOT NULL CHECK (default_bed_count BETWEEN 1 AND 100),
  gender_policy text NOT NULL CHECK (gender_policy IN ('MALE','FEMALE','ANY')),
  reference_price_cents integer CHECK (reference_price_cents >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE room (
  id uuid PRIMARY KEY,
  building_id uuid NOT NULL REFERENCES building(id),
  floor_id uuid NOT NULL,
  room_type_id uuid REFERENCES room_type(id),
  number text NOT NULL CHECK (number = btrim(number) AND length(number) BETWEEN 1 AND 40),
  kind text NOT NULL CHECK (kind IN ('GUEST','UTILITY')),
  gender_policy text CHECK (gender_policy IN ('MALE','FEMALE','ANY')),
  lock_code text CHECK (lock_code = btrim(lock_code) AND length(lock_code) BETWEEN 1 AND 100),
  tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20 AND coalesce(array_ndims(tags),1) = 1 AND array_position(tags,NULL) IS NULL),
  map_x double precision,
  map_y double precision,
  map_width double precision,
  map_height double precision,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (building_id,number),
  FOREIGN KEY (floor_id,building_id) REFERENCES floor(id,building_id),
  CHECK ((kind = 'GUEST' AND room_type_id IS NOT NULL) OR (kind = 'UTILITY' AND room_type_id IS NULL)),
  CHECK ((map_x IS NULL AND map_y IS NULL AND map_width IS NULL AND map_height IS NULL)
    OR (map_x IS NOT NULL AND map_y IS NOT NULL AND map_width IS NOT NULL AND map_height IS NOT NULL
      AND map_x >= 0 AND map_y >= 0 AND map_width > 0 AND map_height > 0
      AND map_x <= 1 AND map_y <= 1 AND map_width <= 1 AND map_height <= 1
      AND map_x + map_width <= 1 AND map_y + map_height <= 1))
);
CREATE INDEX room_floor_idx ON room(floor_id,id) WHERE archived_at IS NULL;
CREATE INDEX room_room_type_idx ON room(room_type_id,id);

CREATE TABLE bed (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES room(id),
  label text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 50),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,room_id)
);
CREATE UNIQUE INDEX bed_active_label_idx ON bed(room_id,label) WHERE active;
CREATE INDEX bed_active_room_idx ON bed(room_id,id) WHERE active;

-- Final-state validation permits creating a guest room and all its beds atomically.
-- Both parent and child mutations are covered. No writable status/capacity projection.
CREATE FUNCTION inventory_check_room_beds() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected uuid[];
  target uuid;
  room_kind text;
BEGIN
  IF TG_TABLE_NAME = 'room' THEN
    IF TG_OP = 'DELETE' THEN affected := ARRAY[OLD.id];
    ELSIF TG_OP = 'INSERT' THEN affected := ARRAY[NEW.id];
    ELSE affected := ARRAY[OLD.id,NEW.id]; END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN affected := ARRAY[OLD.room_id];
    ELSIF TG_OP = 'INSERT' THEN affected := ARRAY[NEW.room_id];
    ELSE affected := ARRAY[OLD.room_id,NEW.room_id]; END IF;
  END IF;
  FOR target IN SELECT DISTINCT unnest(affected) ORDER BY 1 LOOP
    SELECT kind INTO room_kind FROM room WHERE id=target FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF room_kind = 'UTILITY' AND EXISTS (SELECT 1 FROM bed WHERE room_id=target AND active) THEN
      RAISE EXCEPTION 'UTILITY_CANNOT_HAVE_ACTIVE_BEDS' USING ERRCODE='23514';
    END IF;
    IF room_kind = 'GUEST' AND NOT EXISTS (SELECT 1 FROM bed WHERE room_id=target AND active) THEN
      RAISE EXCEPTION 'GUEST_REQUIRES_ACTIVE_BED' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER room_bed_integrity AFTER INSERT OR UPDATE OR DELETE ON room
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_room_beds();
CREATE CONSTRAINT TRIGGER bed_room_integrity AFTER INSERT OR UPDATE OR DELETE ON bed
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_room_beds();

CREATE TABLE room_closure (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES room(id),
  during daterange NOT NULL CHECK (NOT isempty(during) AND NOT lower_inf(during) AND NOT upper_inf(during)
    AND lower_inc(during) AND NOT upper_inc(during) AND isfinite(lower(during)) AND isfinite(upper(during))),
  type text NOT NULL CHECK (type IN ('MAINTENANCE','RESERVED','OTHER')),
  reason text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 1000),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid REFERENCES staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES staff(id),
  cancel_reason text,
  CHECK ((active AND cancelled_at IS NULL AND cancelled_by IS NULL AND cancel_reason IS NULL)
    OR (NOT active AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL
      AND cancel_reason = btrim(cancel_reason) AND length(cancel_reason) BETWEEN 1 AND 1000))
);
CREATE INDEX room_closure_active_range_idx ON room_closure USING gist (room_id,during) WHERE active;

-- A preview owns only normalized input and its observed object versions, never original XLSX bytes.
CREATE TABLE inventory_import_batch (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES staff(id),
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  normalized_rows jsonb NOT NULL CHECK (jsonb_typeof(normalized_rows) = 'array'),
  preview jsonb NOT NULL CHECK (jsonb_typeof(preview) = 'object'),
  expected_versions jsonb NOT NULL CHECK (jsonb_typeof(expected_versions) = 'array'),
  state text NOT NULL DEFAULT 'PREVIEW' CHECK (state IN ('PREVIEW','IMPORTED')),
  imported_response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  imported_at timestamptz,
  CHECK ((state = 'PREVIEW' AND imported_at IS NULL AND imported_response IS NULL)
    OR (state = 'IMPORTED' AND imported_at IS NOT NULL AND imported_response IS NOT NULL))
);
CREATE INDEX inventory_import_actor_idx ON inventory_import_batch(actor_id,created_at DESC);
