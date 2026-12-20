import { index, int, mysqlEnum, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

// Keep the reservation across user/profile deletion and transaction failure.
export const profilePhotoUploadAttempts = mysqlTable("profile_photo_upload_attempts", {
  attemptId: varchar("attempt_id", { length: 36 }).primaryKey(),
  storageKey: varchar("storage_key", { length: 512 }).notNull(),
  userId: int("user_id").notNull(),
  actorUserId: int("actor_user_id").notNull(),
  // Null only for reservations created before the integrity migration.
  contentSha256: varchar("content_sha256", { length: 64 }),
  byteSize: int("byte_size"),
  state: mysqlEnum("state", ["reserved", "committed", "cleanup_required"]).notNull().default("reserved"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, t => [
  uniqueIndex("profile_photo_upload_key_unique").on(t.storageKey),
  index("profile_photo_upload_state_updated_idx").on(t.state, t.updatedAt),
]);
