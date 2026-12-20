-- Each deferred row trigger must still validate the current room and current rows.
-- Reuse plans only: cold connections otherwise repeatedly plan the same target-room
-- predicates before PostgreSQL's automatic generic-plan heuristic takes effect.
-- This setting covers nested occupancy validators and restores the caller's policy
-- on return or error; it does not change the session default or cache validation results.
ALTER FUNCTION occupancy_validate_room(uuid) SET plan_cache_mode = 'force_generic_plan';
