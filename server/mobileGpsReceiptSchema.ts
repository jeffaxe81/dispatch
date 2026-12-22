/**
 * Candidate GPS acknowledgement ledger for isolated MySQL CI only.
 * No production migration or route. Retain successful receipts for the
 * entire authorized session; expiry cleanup must never remove active receipts.
 * Do not persist raw idempotency keys, session handles or GPS payloads here.
 */
import {bigint,index,int,mysqlTable,primaryKey,uniqueIndex,varchar} from "drizzle-orm/mysql-core";

export const mobileGpsReceipts=mysqlTable("mobile_gps_receipts",{
  sessionHash:varchar("session_hash",{length:64}).notNull(),
  deviceHash:varchar("device_hash",{length:64}).notNull(),
  organizationId:int("organization_id").notNull(),
  teamId:int("team_id").notNull(),
  sequenceNo:int("sequence_no").notNull(),
  idempotencyHash:varchar("idempotency_hash",{length:64}).notNull(),
  payloadHash:varchar("payload_hash",{length:64}).notNull(),
  expiresAtMs:bigint("expires_at_ms",{mode:"number"}).notNull(),
},t=>[
  primaryKey({columns:[t.sessionHash,t.deviceHash,t.organizationId,t.teamId,t.sequenceNo]}),
  uniqueIndex("mobile_gps_receipts_key_unique").on(t.sessionHash,t.deviceHash,t.organizationId,t.teamId,t.idempotencyHash),
  index("mobile_gps_receipts_expiry_idx").on(t.expiresAtMs),
]);
