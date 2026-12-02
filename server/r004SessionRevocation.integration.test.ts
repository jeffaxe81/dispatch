import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { createConnection, type Connection } from "mysql2/promise";
import type { RowDataPacket } from "mysql2";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { and, eq } from "drizzle-orm";
import { accessRoles, auditLogs, userRoleAssignments, users } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { assignUserRole, setDbForTesting } from "./dbLegacy";
import { hashLocalSessionId, isLocalAuthSessionActive, registerLocalAuthSession } from "./localAuthSessions";

// Never connect using the application's DATABASE_URL. Require a separate,
// explicitly opted-in, empty, loopback-only MySQL 8.4 schema.
function settings() {
  if (process.env.NODE_ENV !== "test" ||
      process.env.AXE_RUNTIME_ENV !== "homologation" ||
      process.env.AXE_R004_MYSQL_TESTS !== "true") {
    throw new Error("R004 requires explicit test/homologation opt-in.");
  }
  try {
    const url = new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL ?? "");
    const port = Number(url.port || 3306);
    if (url.protocol !== "mysql:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.pathname !== "/dispatch_r004_homologation" ||
        decodeURIComponent(url.username) !== "r004_test" ||
        !url.password || url.search || url.hash ||
        !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port, user: "r004_test", password: decodeURIComponent(url.password),
      database: "dispatch_r004_homologation", timezone: "Z",
      multipleStatements: false, connectTimeout: 10_000,
    };
  } catch {
    throw new Error("R004 requires r004_test on loopback and schema dispatch_r004_homologation.");
  }
}

let connection: Connection | undefined;
let db: ReturnType<typeof drizzle>;
const syntheticHash = "r004-disposable-credential-snapshot";
const identity = (userId: number) => ({
  userId, jti: randomBytes(32).toString("hex"),
  expiresAt: new Date(Math.floor(Date.now() / 1000) * 1000 + 3600_000),
});

beforeAll(async () => {
  connection = await createConnection(settings());
  await connection.query("SET SESSION time_zone = '+00:00'");
  const [context] = await connection.query<RowDataPacket[]>(
    "SELECT DATABASE() AS db, VERSION() AS version");
  const [tables] = await connection.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE()");
  if (context[0].db !== "dispatch_r004_homologation" ||
      !/^8\.4\./.test(String(context[0].version)) ||
      Number(tables[0].n) !== 0) {
    throw new Error("R004 requires an empty dedicated MySQL 8.4 schema; migration refused.");
  }
  db = drizzle({ client: connection });
  await migrate(db, { migrationsFolder: "drizzle" });
  setDbForTesting(db);
}, 60_000);

afterAll(async () => {
  setDbForTesting(null);
  await connection?.end();
});

async function fixture() {
  const suffix = randomUUID();
  const [target] = await db.insert(users).values({
    openId: `r004-target-${suffix}`, passwordHash: syntheticHash,
  }).$returningId();
  const [other] = await db.insert(users).values({
    openId: `r004-other-${suffix}`, passwordHash: syntheticHash,
  }).$returningId();
  const [oldRole] = await db.insert(accessRoles).values({
    code: `r004-old-${suffix}`, name: "Old synthetic profile", defaultScope: "global",
  }).$returningId();
  const [newRole] = await db.insert(accessRoles).values({
    code: `r004-new-${suffix}`, name: "New synthetic profile", defaultScope: "global",
  }).$returningId();
  const original = await assignUserRole({
    userId: target.id, roleId: oldRole.id, actorUserId: other.id,
  });
  const oldSession = identity(target.id);
  const secondSession = identity(target.id);
  const otherSession = identity(other.id);
  for (const session of [oldSession, secondSession, otherSession]) {
    await registerLocalAuthSession(session, syntheticHash);
    expect(await isLocalAuthSessionActive(session)).toBe(true);
  }
  return { target, other, oldRole, newRole, original, oldSession, secondSession, otherSession };
}

async function assignments(userId: number) {
  return db.select().from(userRoleAssignments).where(eq(userRoleAssignments.userId, userId));
}
async function auditCount(actorUserId: number) {
  const rows = await db.select().from(auditLogs).where(and(
    eq(auditLogs.actorUserId, actorUserId), eq(auditLogs.action, "profile_replaced"),
  ));
  return rows.length;
}

describe("R004 — real MySQL role replacement and session revocation", () => {
  it("replaces the profile, revokes all previous target sessions and preserves other users", async () => {
    const f = await fixture();
    const beforeAudit = await auditCount(f.other.id);
    const replacement = await assignUserRole({
      userId: f.target.id, roleId: f.newRole.id, actorUserId: f.other.id,
    });
    const rows = await assignments(f.target.id);
    expect(rows.filter(row => row.active).map(row => row.id)).toEqual([replacement.id]);
    expect(rows.find(row => row.id === f.original.id)).toMatchObject({
      active: false, activeUserId: null,
    });
    expect(rows.find(row => row.id === replacement.id)).toMatchObject({
      roleId: f.newRole.id, active: true, activeUserId: f.target.id,
    });
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(false);
    expect(await isLocalAuthSessionActive(f.secondSession)).toBe(false);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
    expect(await auditCount(f.other.id)).toBe(beforeAudit + 1);
    const [row] = await db.select().from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(f.oldSession.jti)));
    expect(row.revokedAt).toBeInstanceOf(Date);
    const fresh = identity(f.target.id);
    await registerLocalAuthSession(fresh, syntheticHash);
    expect(await isLocalAuthSessionActive(fresh)).toBe(true);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(false);
  }, 15_000);

  it("rolls back profile AND session revocation when the final audit insert fails", async () => {
    const f = await fixture();
    const beforeAudit = await auditCount(f.other.id);
    // The dedicated empty-schema guard is required before any fixture or DDL.
    // Fail at the final audit INSERT, after the role and session writes.
    expect(Number.isSafeInteger(f.original.id)).toBe(true);
    await connection!.query(
      `ALTER TABLE audit_logs ADD CONSTRAINT r004_fail_audit CHECK (resource_type <> 'user_role_assignment' OR action <> 'profile_replaced' OR resource_id <= ${f.original.id})`
    );
    try {
      const result = await Promise.allSettled([assignUserRole({
        userId: f.target.id, roleId: f.newRole.id, actorUserId: f.other.id,
      })]);
      expect(result[0].status).toBe("rejected");
      if (result[0].status === "rejected") {
        let error: unknown = result[0].reason;
        const seen = new Set<object>();
        const codes: string[] = [];
        while (error && typeof error === "object" && !seen.has(error)) {
          seen.add(error);
          const current = error as { code?: string; cause?: unknown };
          if (current.code) codes.push(current.code);
          error = current.cause;
        }
        expect(codes).toContain("ER_CHECK_CONSTRAINT_VIOLATED");
      }
    } finally {
      await connection!.query("ALTER TABLE audit_logs DROP CHECK r004_fail_audit");
    }
    const rows = await assignments(f.target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: f.original.id, roleId: f.oldRole.id, active: true, activeUserId: f.target.id,
    });
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(true);
    expect(await isLocalAuthSessionActive(f.secondSession)).toBe(true);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
    expect(await auditCount(f.other.id)).toBe(beforeAudit);
  }, 15_000);
});
