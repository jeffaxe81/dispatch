ALTER TABLE `incidents` ADD COLUMN `responsible_agent_id` int NULL;
--> statement-breakpoint
ALTER TABLE `incidents` ADD CONSTRAINT `incidents_responsible_agent_id_users_id_fk` FOREIGN KEY (`responsible_agent_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE NO ACTION;
