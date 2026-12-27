ALTER TABLE `incident_assignments`
  ADD COLUMN `claimed_by_user_id` int NULL AFTER `dispatched_by_user_id`,
  ADD CONSTRAINT `incident_assignments_claimed_by_user_id_users_id_fk`
    FOREIGN KEY (`claimed_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
  ADD INDEX `assignments_claimed_user_idx` (`claimed_by_user_id`);
