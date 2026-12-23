CREATE TABLE `team_location_sequence_receipts` (
  `session_hash` varchar(64) NOT NULL,
  `organization_id` int NOT NULL,
  `team_id` int NOT NULL,
  `sequence_no` int NOT NULL,
  `device_hash` varchar(64) NOT NULL,
  `capture_id` varchar(36) NOT NULL,
  `payload_hash` varchar(64) NOT NULL,
  PRIMARY KEY (`session_hash`,`organization_id`,`team_id`,`sequence_no`),
  UNIQUE KEY `team_location_sequence_capture_uidx` (`session_hash`,`organization_id`,`team_id`,`capture_id`),
  CONSTRAINT `team_location_sequence_session_fk` FOREIGN KEY (`session_hash`) REFERENCES `local_auth_sessions` (`session_hash`) ON DELETE CASCADE
);
