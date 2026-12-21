import { index, int, mysqlEnum, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

// Deliberately no FKs: keep cleanup evidence if a submission or user is deleted.
export const formAttachmentUploadAttempts = mysqlTable("form_attachment_upload_attempts", {
  attemptId: varchar("attempt_id", { length: 36 }).primaryKey(),
  tenantId: int("tenant_id").notNull(),
  submissionId: int("submission_id").notNull(),
  actorUserId: int("actor_user_id").notNull(),
  storageKey: varchar("storage_key", { length: 512 }).notNull(),
  sha256: varchar("sha256", { length: 64 }).notNull(),
  sizeBytes: int("size_bytes").notNull(),
  state: mysqlEnum("state", ["reserved", "committed", "cleanup_required"]).notNull().default("reserved"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, t => [
  uniqueIndex("form_attachment_upload_key_unique").on(t.storageKey),
  index("form_attachment_upload_state_idx").on(t.tenantId, t.state, t.updatedAt),
]);
