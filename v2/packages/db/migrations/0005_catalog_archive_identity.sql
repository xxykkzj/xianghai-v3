-- Archived display names/numbers may be reused by new identities.
-- Existing UUIDs and every historical foreign key remain unchanged.
-- Leave 0004 and its checksum intact for already migrated TEST/UAT installations.
ALTER TABLE building DROP CONSTRAINT building_name_key;
CREATE UNIQUE INDEX building_active_name_idx ON building(name) WHERE archived_at IS NULL;

ALTER TABLE floor DROP CONSTRAINT floor_building_id_name_key;
CREATE UNIQUE INDEX floor_active_name_idx ON floor(building_id,name) WHERE archived_at IS NULL;

ALTER TABLE room_type DROP CONSTRAINT room_type_name_key;
CREATE UNIQUE INDEX room_type_active_name_idx ON room_type(name) WHERE archived_at IS NULL;

ALTER TABLE room DROP CONSTRAINT room_building_id_number_key;
CREATE UNIQUE INDEX room_active_number_idx ON room(building_id,number) WHERE archived_at IS NULL;
