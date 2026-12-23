-- Existing whole-second values retain their original instant.
ALTER TABLE `team_locations`
  MODIFY COLUMN `captured_at` TIMESTAMP(3) NOT NULL,
  MODIFY COLUMN `received_at` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);
--> statement-breakpoint
ALTER TABLE `teams` MODIFY COLUMN `last_location_at` TIMESTAMP(3) NULL DEFAULT NULL;
