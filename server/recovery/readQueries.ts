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

const CRITICAL_TABLE_COUNT_SQL = Object.freeze({
  users: "SELECT COUNT(*) AS count FROM users",
  user_profiles: "SELECT COUNT(*) AS count FROM user_profiles",
  teams: "SELECT COUNT(*) AS count FROM teams",
  incidents: "SELECT COUNT(*) AS count FROM incidents",
  incident_assignments: "SELECT COUNT(*) AS count FROM incident_assignments",
  incident_evidence: "SELECT COUNT(*) AS count FROM incident_evidence",
  audit_logs: "SELECT COUNT(*) AS count FROM audit_logs",
});

export function criticalTableCountSql(table: (typeof CRITICAL_TABLES)[number]): string {
  if (!Object.hasOwn(CRITICAL_TABLE_COUNT_SQL, table)) {
    throw new Error("Recovery critical table not allowed");
  }
  return CRITICAL_TABLE_COUNT_SQL[table];
}

type QueryRow = Record<string, unknown>;

// Defense in depth: a future caller cannot turn the recovery read helper into
// a generic SQL execution path, even if a dynamic string reaches it.
export async function executeRecoveryReadQuery(
  connection: Pick<Connection, "query">,
  sql: string
): Promise<QueryRow[]> {
  // Dispatch to explicit statements. A caller-supplied string is only a
  // selector, never passed to the database driver.
  let rows: unknown;
  switch (sql) {
    case CRITICAL_TABLE_COUNT_SQL.users:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM users");
      break;
    case CRITICAL_TABLE_COUNT_SQL.user_profiles:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM user_profiles");
      break;
    case CRITICAL_TABLE_COUNT_SQL.teams:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM teams");
      break;
    case CRITICAL_TABLE_COUNT_SQL.incidents:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM incidents");
      break;
    case CRITICAL_TABLE_COUNT_SQL.incident_assignments:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM incident_assignments");
      break;
    case CRITICAL_TABLE_COUNT_SQL.incident_evidence:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM incident_evidence");
      break;
    case CRITICAL_TABLE_COUNT_SQL.audit_logs:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM audit_logs");
      break;
    case RECOVERY_READ_SQL.empty:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'");
      break;
    case RECOVERY_READ_SQL.evidence:
      [rows] = await connection.query("SELECT id, storage_key, file_name, content_type, byte_size FROM incident_evidence");
      break;
    case RECOVERY_READ_SQL.profiles:
      [rows] = await connection.query("SELECT id, avatar_storage_key, avatar_content_type FROM user_profiles WHERE avatar_storage_key IS NOT NULL");
      break;
    case RECOVERY_READ_SQL.orphanEvidence:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM incident_evidence AS evidence LEFT JOIN incidents AS incident ON incident.id = evidence.incident_id WHERE incident.id IS NULL");
      break;
    case RECOVERY_READ_SQL.orphanAssignments:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM incident_assignments AS assignment LEFT JOIN incidents AS incident ON incident.id = assignment.incident_id WHERE incident.id IS NULL");
      break;
    case RECOVERY_READ_SQL.brokenProfileUserLinks:
      [rows] = await connection.query("SELECT COUNT(*) AS count FROM user_profiles AS profile LEFT JOIN users AS user ON user.id = profile.user_id WHERE user.id IS NULL");
      break;
    default:
      throw new Error("Recovery read query not allowed");
  }
  if (!Array.isArray(rows)) {
    throw new Error("database query did not return rows");
  }
  return rows as QueryRow[];
}
