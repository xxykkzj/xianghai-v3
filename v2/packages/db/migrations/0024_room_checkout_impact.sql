-- Server-derived actual departure scope. Legacy intents conservatively exclude no cards.
ALTER TABLE room_checkout_intent ADD COLUMN previous_intent_id uuid UNIQUE REFERENCES room_checkout_intent(id),
 ADD CONSTRAINT room_checkout_previous_not_self CHECK(previous_intent_id IS DISTINCT FROM id),
 ADD COLUMN departing_stay_ids uuid[] NOT NULL DEFAULT '{}',
 ADD CONSTRAINT room_checkout_departure_scope CHECK(cardinality(departing_stay_ids)<=500 AND array_position(departing_stay_ids,NULL) IS NULL);
CREATE FUNCTION preserve_room_checkout_departure_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.departing_stay_ids,NEW.previous_intent_id) IS DISTINCT FROM (OLD.departing_stay_ids,OLD.previous_intent_id) THEN
  RAISE EXCEPTION 'ROOM_CHECKOUT_DEPARTURE_SCOPE_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER room_checkout_departure_scope BEFORE UPDATE ON room_checkout_intent FOR EACH ROW EXECUTE FUNCTION preserve_room_checkout_departure_scope();
