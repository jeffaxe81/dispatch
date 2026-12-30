import type { Connection } from "mysql2/promise";

export const CRITICAL_TABLES = [
  "users",
  "user_profiles",
  "teams",
  "incidents",
  "incident_assignments",
  "incident_evidence",
  "audit_logs",
] as const;

export const RECOVERY_READ_SQL = Object.freeze({
  empty: "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
  evidence: "SELECT id, storage_key, file_name, content_type, byte_size FROM incident_evidence",
  profiles: "SELECT id, avatar_storage_key, avatar_content_type FROM user_profiles WHERE avatar_storage_key IS NOT NULL",
  orphanEvidence: "SELECT COUNT(*) AS count FROM incident_evidence AS evidence LEFT JOIN incidents AS incident ON incident.id = evidence.incident_id WHERE incident.id IS NULL",
  orphanAssignments: "SELECT COUNT(*) AS count FROM incident_assignments AS assignment LEFT JOIN incidents AS incident ON incident.id = assignment.incident_id WHERE incident.id IS NULL",
  brokenProfileUserLinks: "SELECT COUNT(*) AS count FROM user_profiles AS profile LEFT JOIN users AS user ON user.id = profile.user_id WHERE user.id IS NULL",
});

export function criticalTableCountSql(table: (typeof CRITICAL_TABLES)[number]): string {
  return `SELECT COUNT(*) AS count FROM ${table}`;
}

const ALLOWED_READS = new Set<string>([
  ...Object.values(RECOVERY_READ_SQL),
  ...CRITICAL_TABLES.map(criticalTableCountSql),
]);

type QueryRow = Record<string, unknown>;

// Defense in depth: a future caller cannot turn the recovery read helper into
// a generic SQL execution path, even if a dynamic string reaches it.
export async function executeRecoveryReadQuery(
  connection: Pick<Connection, "query">,
  sql: string
): Promise<QueryRow[]> {
  if (!ALLOWED_READS.has(sql)) {
    throw new Error("Recovery read query not allowed");
  }
  const [rows] = await connection.query(sql);
  if (!Array.isArray(rows)) {
    throw new Error("database query did not return rows");
  }
  return rows as QueryRow[];
}
