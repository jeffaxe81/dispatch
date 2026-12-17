CREATE TABLE `mobile_device_enrollments` (
  `device_hash` varchar(64) NOT NULL PRIMARY KEY,
  `nonce_hash` varchar(64) NOT NULL,
  `user_id` int NOT NULL,
  `organization_id` int NOT NULL,
  `team_id` int NOT NULL,
  `issued_at_ms` bigint NOT NULL,
  `expires_at_ms` bigint NOT NULL,
  `proved_at_ms` bigint,
  `approved_at_ms` bigint,
  `approved_by_user_id` int,
  UNIQUE KEY `mobile_enrollment_nonce_unique` (`nonce_hash`)
);
--> statement-breakpoint
CREATE TABLE `mobile_request_nonces` (
  `session_hash` varchar(64) NOT NULL PRIMARY KEY,
  `nonce_hash` varchar(64) NOT NULL,
  `issued_at_ms` bigint NOT NULL,
  `expires_at_ms` bigint NOT NULL,
  `consumed_at_ms` bigint,
  UNIQUE KEY `mobile_request_nonce_unique` (`nonce_hash`)
);
