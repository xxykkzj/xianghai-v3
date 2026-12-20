-- Explicit identifiers; historical serial values have unknown provenance and stay untouched.
ALTER TABLE key_card
  ADD COLUMN printed_card_number text CHECK(printed_card_number ~ '^NO\.[0-9]{6}$'),
  ADD COLUMN chip_serial text CHECK(length(chip_serial) BETWEEN 1 AND 200 AND chip_serial=btrim(chip_serial) AND chip_serial !~ '[[:cntrl:]]');
-- An ended issuance keeps its identity forever, while a returned physical card may be issued again.
CREATE UNIQUE INDEX key_card_active_printed_identity ON key_card(printed_card_number)
  WHERE printed_card_number IS NOT NULL AND state IN ('ISSUED','LOST');
CREATE UNIQUE INDEX key_card_active_chip_identity ON key_card(chip_serial)
  WHERE chip_serial IS NOT NULL AND state IN ('ISSUED','LOST');
CREATE FUNCTION preserve_card_physical_identities() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.chip_serial IS DISTINCT FROM OLD.chip_serial THEN
    RAISE EXCEPTION 'CARD_CHIP_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.printed_card_number IS DISTINCT FROM OLD.printed_card_number
     AND (OLD.source<>'DEVICE' OR OLD.printed_card_number IS NOT NULL OR NEW.printed_card_number IS NULL) THEN
    RAISE EXCEPTION 'CARD_PRINTED_NUMBER_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER card_physical_identities BEFORE UPDATE ON key_card
  FOR EACH ROW EXECUTE FUNCTION preserve_card_physical_identities();
