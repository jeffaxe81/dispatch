import type { Connection } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { CRITICAL_TABLES, criticalTableCountSql, executeRecoveryReadQuery } from "./readQueries";

const knownReads = [
  "SELECT COUNT(*) AS count FROM users",
  "SELECT COUNT(*) AS count FROM user_profiles",
  "SELECT COUNT(*) AS count FROM teams",
  "SELECT COUNT(*) AS count FROM incidents",
  "SELECT COUNT(*) AS count FROM incident_assignments",
  "SELECT COUNT(*) AS count FROM incident_evidence",
  "SELECT COUNT(*) AS count FROM audit_logs",
  "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
  "SELECT id, storage_key, file_name, content_type, byte_size FROM incident_evidence",
  "SELECT id, avatar_storage_key, avatar_content_type FROM user_profiles WHERE avatar_storage_key IS NOT NULL",
  "SELECT COUNT(*) AS count FROM incident_evidence AS evidence LEFT JOIN incidents AS incident ON incident.id = evidence.incident_id WHERE incident.id IS NULL",
  "SELECT COUNT(*) AS count FROM incident_assignments AS assignment LEFT JOIN incidents AS incident ON incident.id = assignment.incident_id WHERE incident.id IS NULL",
  "SELECT COUNT(*) AS count FROM user_profiles AS profile LEFT JOIN users AS user ON user.id = profile.user_id WHERE user.id IS NULL",
];

describe("allowlist fechada das leituras SQL de recuperação", () => {
  it("resolve apenas tabelas críticas literais e recusa propriedades herdadas", () => {
    expect(CRITICAL_TABLES.map(criticalTableCountSql)).toEqual(knownReads.slice(0,7));
    for (const value of ["users; SELECT 1", "__proto__", "constructor", "unknown_table"]) {
      expect(() => criticalTableCountSql(value as typeof CRITICAL_TABLES[number])).toThrow("Recovery critical table not allowed");
    }
  });
  it.each(knownReads)("preserva a consulta existente %s", async sql => {
    const query = vi.fn(async () => [[{ count: 3 }], []]);
    const connection = { query } as unknown as Pick<Connection, "query">;
    await expect(executeRecoveryReadQuery(connection, sql)).resolves.toEqual([{ count: 3 }]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(sql);
  });

  it.each([
    "SELECT COUNT(*) AS count FROM unknown_table",
    "SELECT COUNT(*) AS count FROM users; SELECT 1",
    "UPDATE users SET id = id",
  ])("bloqueia consulta fora da lista antes de chamar o driver: %s", async sql => {
    const query = vi.fn(async () => [[], []]);
    const connection = { query } as unknown as Pick<Connection, "query">;
    await expect(executeRecoveryReadQuery(connection, sql)).rejects.toThrow("Recovery read query not allowed");
    expect(query).not.toHaveBeenCalled();
  });

  it("recusa resultado que não contém linhas", async () => {
    const query = vi.fn(async () => [{ affectedRows: 1 }, []]);
    const connection = { query } as unknown as Pick<Connection, "query">;
    await expect(executeRecoveryReadQuery(connection, knownReads[0])).rejects.toThrow("database query did not return rows");
  });
});
