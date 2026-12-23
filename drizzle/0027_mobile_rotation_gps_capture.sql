-- Additive, nullable compatibility columns; leave legacy rows unchanged.
-- Native authorization is still dormant. Apply only through reviewed deployment.
ALTER TABLE `team_locations` ADD COLUMN `capture_id` varchar(36) NULL, ADD COLUMN `capture_scope_org_id` int NULL, ADD COLUMN `capture_payload_hash` varchar(64) NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `locations_scope_capture_uidx` ON `team_locations` (`capture_scope_org_id`, `team_id`, `user_id`, `capture_id`);
--> statement-breakpoint
ALTER TABLE `mobile_sessions` ADD COLUMN `family_hash` varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX `mobile_sessions_device_family_idx` ON `mobile_sessions` (`device_hash`, `family_hash`);
