CREATE TABLE `gps_actor_request_quotas` (
  `actor_user_id` int NOT NULL,
  `window_started_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `request_count` int NOT NULL DEFAULT 0,
  PRIMARY KEY (`actor_user_id`),
  CONSTRAINT `gps_actor_request_quotas_actor_fk` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
);
