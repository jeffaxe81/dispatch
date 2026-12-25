ALTER TABLE `incident_assignments`
  ADD COLUMN `claimed_by_user_id` int NULL AFTER `dispatched_by_user_id`;

ALTER TABLE `incident_assignments`
  ADD CONSTRAINT `incident_assignments_claimed_by_user_id_users_id_fk`
  FOREIGN KEY (`claimed_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL;

CREATE INDEX `assignments_claimed_user_idx` ON `incident_assignments` (`claimed_by_user_id`);
