CREATE TABLE `form_attachment_upload_attempts` (
  `attempt_id` varchar(36) NOT NULL,
  `tenant_id` int NOT NULL,
  `submission_id` int NOT NULL,
  `actor_user_id` int NOT NULL,
  `storage_key` varchar(512) NOT NULL,
  `sha256` varchar(64) NOT NULL,
  `size_bytes` int NOT NULL,
  `state` enum('reserved','committed','cleanup_required') NOT NULL DEFAULT 'reserved',
  `created_at` timestamp NOT NULL DEFAULT (now()),
  `updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `form_attachment_upload_attempts_attempt_id` PRIMARY KEY (`attempt_id`),
  CONSTRAINT `form_attachment_upload_key_unique` UNIQUE (`storage_key`),
  INDEX `form_attachment_upload_state_idx` (`tenant_id`,`state`,`updated_at`)
);
