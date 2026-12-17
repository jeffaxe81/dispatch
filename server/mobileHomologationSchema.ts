import {bigint,int,mysqlTable,varchar,uniqueIndex} from "drizzle-orm/mysql-core";
export const mobileDeviceEnrollments=mysqlTable("mobile_device_enrollments",{
  deviceHash:varchar("device_hash",{length:64}).primaryKey(),
  nonceHash:varchar("nonce_hash",{length:64}).notNull(),
  userId:int("user_id").notNull(),
  organizationId:int("organization_id").notNull(),
  teamId:int("team_id").notNull(),
  issuedAtMs:bigint("issued_at_ms",{mode:"number"}).notNull(),
  expiresAtMs:bigint("expires_at_ms",{mode:"number"}).notNull(),
  provedAtMs:bigint("proved_at_ms",{mode:"number"}),
  approvedAtMs:bigint("approved_at_ms",{mode:"number"}),
  approvedByUserId:int("approved_by_user_id")
},t=>[uniqueIndex("mobile_enrollment_nonce_unique").on(t.nonceHash)]);
export const mobileRequestNonces=mysqlTable("mobile_request_nonces",{
  sessionHash:varchar("session_hash",{length:64}).primaryKey(),
  nonceHash:varchar("nonce_hash",{length:64}).notNull(),
  issuedAtMs:bigint("issued_at_ms",{mode:"number"}).notNull(),
  expiresAtMs:bigint("expires_at_ms",{mode:"number"}).notNull(),
  consumedAtMs:bigint("consumed_at_ms",{mode:"number"})
},t=>[uniqueIndex("mobile_request_nonce_unique").on(t.nonceHash)]);
