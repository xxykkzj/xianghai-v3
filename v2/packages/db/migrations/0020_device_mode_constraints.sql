-- Serialize mappings with building mode changes, including direct database writes.
CREATE FUNCTION require_device_room_mapping() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mode text;
BEGIN
 IF TG_TABLE_NAME='building' THEN
  IF NEW.key_mode='DEVICE' AND EXISTS (
   SELECT 1 FROM room WHERE building_id=NEW.id AND kind='GUEST' AND archived_at IS NULL AND (lock_code IS NULL OR btrim(lock_code)='')
  ) THEN RAISE EXCEPTION 'DEVICE_ROOM_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT key_mode INTO mode FROM building WHERE id=NEW.building_id FOR SHARE;
  IF mode='DEVICE' AND NEW.kind='GUEST' AND NEW.archived_at IS NULL AND (NEW.lock_code IS NULL OR btrim(NEW.lock_code)='') THEN
   RAISE EXCEPTION 'DEVICE_ROOM_MAPPING_REQUIRED' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER building_device_mapping BEFORE INSERT OR UPDATE OF key_mode ON building FOR EACH ROW EXECUTE FUNCTION require_device_room_mapping();
CREATE TRIGGER room_device_mapping BEFORE INSERT OR UPDATE OF building_id,kind,archived_at,lock_code ON room FOR EACH ROW EXECUTE FUNCTION require_device_room_mapping();
