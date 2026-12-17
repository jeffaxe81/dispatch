/** Dormant schema: provisioned only in an isolated homologation fixture. */
import { bigint, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const mobileDeviceKeys = mysqlTable("mobile_device_keys", {
  deviceHash: varchar("device_hash", {length:64}).primaryKey(),
  publicKeySpki: varchar("public_key_spki", {length:256}).notNull(),
  keyHash: varchar("key_hash", {length:64}).notNull(),
  enrolledAtMs: bigint("enrolled_at_ms", {mode:"number"}).notNull(),
}, table => [uniqueIndex("mobile_device_key_hash_unique").on(table.keyHash)]);
