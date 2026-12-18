-- Additive lookup index: detect UUID reuse for the same actor/team after tenant transfer.
-- Keep the existing scoped unique index and all historical rows unchanged.
CREATE INDEX `locations_actor_capture_idx` ON `team_locations` (`team_id`, `user_id`, `capture_id`);
