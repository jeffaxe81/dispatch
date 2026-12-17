/** Candidate schema; only provisioned in isolated CI until migration review. */
import { bigint, index, int, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const mobileDeviceProofChallenges = mysqlTable("mobile_device_proof_challenges", {
  nonceHash: varchar("nonce_hash", {length:64}).primaryKey(),
  codeHash: varchar("code_hash", {length:64}).notNull(),
  deviceHash: varchar("device_hash", {length:64}).notNull(),
  userId: int("user_id").notNull(),
  organizationId: int("organization_id").notNull(),
  teamId: int("team_id").notNull(),
  issuedAtMs: bigint("issued_at_ms", {mode:"number"}).notNull(),
  expiresAtMs: bigint("expires_at_ms", {mode:"number"}).notNull(),
  consumedAtMs: bigint("consumed_at_ms", {mode:"number"}),
}, table => [
  uniqueIndex("mobile_proof_code_unique").on(table.codeHash),
  index("mobile_proof_device_idx").on(table.deviceHash),
  index("mobile_proof_expiry_idx").on(table.expiresAtMs),
]);
