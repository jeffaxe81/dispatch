import { index, int, mysqlTable, primaryKey, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import { users } from "./schema";

/**
 * Persist only a SHA-256 digest of the JWT's random jti; never the JWT or
 * plaintext identifier. Shared by every backend instance for revocation.
 */
export const localAuthSessions = mysqlTable(
  "local_auth_sessions",
  {
    sessionHash: varchar("session_hash", { length: 64 }).primaryKey(),
    userId: int("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  table => [
    index("local_auth_sessions_user_idx").on(table.userId),
    index("local_auth_sessions_expiry_idx").on(table.expiresAt),
  ],
);

/** Scoped to the authenticated local session; purge with its registry row.
 * Only the logical device digest, UUID and fingerprint are retained here. */
export const teamLocationSequenceReceipts=mysqlTable("team_location_sequence_receipts",{
  sessionHash:varchar("session_hash",{length:64}).notNull().references(()=>localAuthSessions.sessionHash,{onDelete:"cascade"}),
  organizationId:int("organization_id").notNull(),
  teamId:int("team_id").notNull(),
  sequence:int("sequence_no").notNull(),
  deviceHash:varchar("device_hash",{length:64}).notNull(),
  captureId:varchar("capture_id",{length:36}).notNull(),
  payloadHash:varchar("payload_hash",{length:64}).notNull(),
},t=>[
  primaryKey({columns:[t.sessionHash,t.organizationId,t.teamId,t.sequence]}),
  uniqueIndex("team_location_sequence_capture_uidx").on(t.sessionHash,t.organizationId,t.teamId,t.captureId),
]);
