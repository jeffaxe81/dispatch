CREATE TABLE `profile_photo_upload_attempts` (
  `attempt_id` varchar(36) NOT NULL,
  `storage_key` varchar(512) NOT NULL,
  `user_id` int NOT NULL,
  `actor_user_id` int NOT NULL,
  `state` enum('reserved','committed','cleanup_required') NOT NULL DEFAULT 'reserved',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`attempt_id`),
  UNIQUE KEY `profile_photo_upload_key_unique` (`storage_key`),
  KEY `profile_photo_upload_state_updated_idx` (`state`, `updated_at`)
);
