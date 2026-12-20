-- Preserve historical reservations without inventing a trusted digest.
ALTER TABLE `profile_photo_upload_attempts`
  ADD COLUMN `content_sha256` varchar(64) NULL,
  ADD COLUMN `byte_size` int NULL;
