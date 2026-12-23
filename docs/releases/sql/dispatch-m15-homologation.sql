-- Provision ONLY in a fresh dedicated Dispatch homologation schema.
-- No automatic migration; never execute against Central production or Motor.
CREATE TABLE dispatch_m15_event_receipt (
  event_key BINARY(32) PRIMARY KEY,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  result ENUM('reserved','processed','ignored') NOT NULL,
  reason ENUM('stale_version') NULL,
  CHECK (reason IS NULL OR result = 'ignored')
) ENGINE=InnoDB;
CREATE TABLE dispatch_m15_projection (
  asset_key BINARY(32) PRIMARY KEY,
  asset_version INT UNSIGNED NOT NULL,
  event_key BINARY(32) NULL,
  CHECK (asset_version <= 2147483647),
  CHECK ((asset_version=0 AND event_key IS NULL) OR (asset_version>0 AND event_key IS NOT NULL))
) ENGINE=InnoDB;
CREATE TABLE dispatch_m15_delivery_audit (
  delivery_key BINARY(32) PRIMARY KEY,
  event_key BINARY(32) NOT NULL,
  entry_json JSON NOT NULL,
  INDEX dispatch_m15_audit_event (event_key)
) ENGINE=InnoDB;
