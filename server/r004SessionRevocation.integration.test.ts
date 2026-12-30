import { DurableTransitionQueue, type DurableAck } from "../client/src/lib/durableTransitionQueue";
import {formTemplates, formVersions, formBindings, formSubmissions} from "../drizzle/formsSchema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COOKIE_NAME } from "../shared/const";
import { authenticateLocalRequest, createLocalSessionToken, hashLocalPassword, verifyLocalSessionToken } from "./localAuth";
import superjson from "superjson";
import { SignJWT } from "jose";
import { createConnection, createPool, type Connection } from "mysql2/promise";
import type { QueryOptions, RowDataPacket } from "mysql2";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { and, eq, sql } from "drizzle-orm";
import { profilePhotoUploadAttempts } from "../drizzle/profilePhotoUploadSchema";
import { assertGlobalPermission, assertOrganizationPermission, assertIntegrationApprovalAdministrator } from "./accessControl";
import { workflowTenantScopes } from "./workflow/workflowTenantScopeSchema";
import { createSimulatedWorkflowForTenant, updateSimulatedWorkflowForTenant, deleteSimulatedWorkflowForTenant } from "./workflow/workflowTenantFacade";
import { setSimulatedWorkflowActive } from "./workflow/workflowPersistence";
import { executeSimulatedWorkflow, retrySimulatedWorkflowExecution } from "./workflow/workflowExecutionPersistence";
import { accessPermissions, accessRoles, alrtIncomingEvents, externalIncidentReviews, workflows, workflowVersions, workflowExecutions, auditLogs, generalSettings, integrationConnections, integrationCredentials, integrationWebhooks, integrationOpenapiSpecs, integrationOpenapiOperations, incidents, incidentAssignments, incidentEvents, organizations, organizationalUnits, rolePermissions, teamLocations, gpsActorRequestQuotas, gpsClusterIngressQuota, teams, userRoleAssignments, userProfiles, users, vehicles, incidentTransitionCommandReceipts } from "../drizzle/schema";
import { localAuthSessions, teamLocationSequenceReceipts } from "../drizzle/localAuthSessionsSchema";
import { incidentTenantScopes, vehicleTenantScopes } from "../drizzle/tenantScopeSchema";
import { incidentEvidenceUploadAttempts } from "../drizzle/incidentEvidenceUploadSchema";
import { evidenceRecoveryReason } from "./evidenceReconciliation";
import { readRoleScopeInventory } from "./operations/roleScopeInventory";
import { reviewAdministrativeDelegation } from "./administrativeDelegationReview";
import { readOperationalScopeInventory } from "./operations/operationalScopeInventory";
import { createIncidentForTenant, createTeamForTenant, createVehicleForTenant, listTeamsForTenant, listVehiclesForTenant } from "./tenantOperational";
import { approveAlrtProductionReadiness, confirmExternalIncidentReview, listProfilePhotoReconciliationCandidates, uploadUserProfilePhoto, createSimulatedIntegrationConnection, updateSimulatedIntegrationConnection, deleteSimulatedIntegrationConnection, activateAlrtHomologationConnection, createSimulatedIntegrationWebhook, deleteSimulatedIntegrationWebhook, createSimulatedIntegrationCredential, deleteSimulatedIntegrationCredential, importSimulatedOpenapiSpec, generateSimulatedConnectorFromOpenapiOperation, simulateOpenapiOperationTest, assignTeamToIncident, assignUserRole, assignUserRoleWithDelegation, createManualUser, createIncident, createVehicle, createAccessRole, createAccessPermission, createOrganization, createOrganizationalUnit, updateOrganization, updateOrganizationalUnit, updateGeneralMapSettings, resetSolutionOperationalData, SOLUTION_RESET_CONFIRMATIONS, updateOperationalUser, updateUserProfileAccess, setUserLocalCredentials, updateIncident, permanentlyDeleteIncident, recordTeamLocation, transitionIncident, setUserRoleAssignmentActive, setUserRoleAssignmentActiveWithDelegation, updateAccessRole, updateTeamStatus, updateTeamShift, consumeAlrtDistributedRateLimit, reserveGpsClusterIngress, setDbForTesting } from "./dbLegacy";
import { hashLocalSessionId, isLocalAuthSessionActive, purgeExpiredLocalAuthSessions, registerLocalAuthSession, revokeLocalAuthSession } from "./localAuthSessions";
import { gpsCapturePayloadHash } from "./teamLocationCapture";
import { GPS_CLUSTER_INGRESS_POLICY } from "./_core/gpsClusterIngress";
import { GPS_MAX_WRITES_PER_WINDOW, GPS_WRITE_WINDOW_SECONDS, GPS_MAX_REQUESTS_PER_WINDOW, GPS_REQUEST_WINDOW_SECONDS } from "./teamLocationSequence";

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

// Test-only synchronization: every query still reaches a real MySQL connection.
// Pause after the first user-row lock has actually been acquired.
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function isUserLock(query: string) {
  const normalized = query.toLowerCase();
  return normalized.includes("from `users`") && normalized.includes("for update");
}

function pauseAtUserLock(client: Connection, matches = isUserLock) {
  const locked = deferred();
  const release = deferred();
  let paused = false;
  const observed = new Proxy(client, {
    get(target, property) {
      if (property === "query") {
        return async (query: string | QueryOptions, values?: unknown[]) => {
          const result = await target.query(query as QueryOptions, values);
          if (!paused && matches(typeof query === "string" ? query : query.sql)) {
            paused = true;
            locked.resolve();
            await release.promise;
          }
          return result;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { database: drizzle({ client: observed }), locked, release };
}

async function deadline(promise: Promise<unknown>, stage: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("R004 barrier timeout: " + stage)), 6_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function observeWaitingUserLock(threadId: number, matches = isUserLock) {
  const until = Date.now() + 6_000;
  while (Date.now() < until) {
    // Own connections are visible without a global PROCESS grant.
    const [rows] = await connection!.query<RowDataPacket[]>("SHOW FULL PROCESSLIST");
    if (rows.some(row =>
      Number(row.Id) === threadId &&
      row.Command === "Query" &&
      matches(String(row.Info ?? "")) &&
      Number(row.Time) >= 1
    )) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("R004 contender was not observed waiting at the user lock.");
}

async function concurrencyCase(firstOperation: "login" | "replace") {
  const f = await fixture();
  const fresh = identity(f.target.id);
  const clients: Connection[] = [];
  let firstDone: Promise<PromiseSettledResult<unknown>[]> | undefined;
  let secondDone: Promise<PromiseSettledResult<unknown>[]> | undefined;
  let gate: ReturnType<typeof pauseAtUserLock> | undefined;
  try {
    for (let i = 0; i < 2; i++) {
      const client = await createConnection(settings());
      clients.push(client);
      await client.query("SET SESSION time_zone = '+00:00'");
      await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await client.query("SET SESSION innodb_lock_wait_timeout = 12");
    }
    const thread = async (client: Connection) => {
      const [rows] = await client.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      return Number(rows[0].id);
    };
    const ids = await Promise.all([thread(connection!), thread(clients[0]), thread(clients[1])]);
    expect(new Set(ids).size).toBe(3);

    const login = () => registerLocalAuthSession(fresh, syntheticHash);
    const replace = () => assignUserRole({
      userId: f.target.id, roleId: f.newRole.id, actorUserId: f.other.id,
    });
    gate = pauseAtUserLock(clients[0]);
    // Both production functions capture their database before opening their
    // transaction. Switch the test injection only after the first is locked.
    setDbForTesting(gate.database);
    firstDone = Promise.allSettled([firstOperation === "login" ? login() : replace()]);
    await deadline(gate.locked.promise, "first transaction holds users row");

    setDbForTesting(drizzle({ client: clients[1] }));
    secondDone = Promise.allSettled([firstOperation === "login" ? replace() : login()]);
    await observeWaitingUserLock(ids[2]);
    gate.release.resolve();

    const results = [...await firstDone, ...await secondDone];
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"]);

    setDbForTesting(db);
    const rows = await assignments(f.target.id);
    expect(rows.filter(row => row.active).map(row => row.roleId)).toEqual([f.newRole.id]);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(false);
    expect(await isLocalAuthSessionActive(f.secondSession)).toBe(false);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
    const persisted = await db.select().from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(fresh.jti)));
    expect(persisted).toHaveLength(1);
    if (firstOperation === "login") {
      expect(persisted[0].revokedAt).toBeInstanceOf(Date);
      expect(await isLocalAuthSessionActive(fresh)).toBe(false);
    } else {
      expect(persisted[0].revokedAt).toBeNull();
      expect(await isLocalAuthSessionActive(fresh)).toBe(true);
    }
  } finally {
    gate?.release.resolve();
    await Promise.all([firstDone, secondDone].filter(Boolean));
    setDbForTesting(db);
    for (const client of clients) {
      await client.rollback().catch(() => {});
      await client.end().catch(() => {});
    }
  }
}

// Two real MySQL connections serialize a candidate delegation against
// replacement of the acting administrator's own profile.
async function delegatedConcurrencyCase(first: "delegation" | "actor_replacement", change: "actor_replacement" | "catalog" | "team" = "actor_replacement") {
  const f = await fixture();
  const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
  const [org] = await db.insert(organizations).values({
    code: "race-" + suffix, name: "Synthetic race organization",
  }).$returningId();
  expect(await db.select().from(accessRoles).where(eq(accessRoles.code, "administrador"))).toHaveLength(0);
  const [adminRole] = await db.insert(accessRoles).values({
    code: "administrador", name: "Synthetic race administrator", defaultScope: "organizacao",
  }).$returningId();
  const clients: Connection[] = [];
  let gate: ReturnType<typeof pauseAtUserLock> | undefined;
  let firstDone: Promise<PromiseSettledResult<unknown>[]> | undefined;
  let secondDone: Promise<PromiseSettledResult<unknown>[]> | undefined;
  try {
    const [operatorRole] = await db.insert(accessRoles).values({
      code: "race-op-" + suffix, name: "Synthetic race operator", defaultScope: "organizacao",
    }).$returningId();
    for (const code of ["roles.assign", "occurrences.view"]) {
      const [existing] = await db.select({ id: accessPermissions.id })
        .from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: code.split(".")[0], action: code.split(".")[1],
      }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: adminRole.id, permissionId: permission.id });
      if (code === "occurrences.view")
        await db.insert(rolePermissions).values({ roleId: operatorRole.id, permissionId: permission.id });
    }
    // The scope race targets a new team grant, not an existing invalid grant.
    const [team] = await db.insert(teams).values({
      code: "race-" + suffix, name: "Synthetic race team", agency: "CI", organizationId: org.id,
    }).$returningId();
    const [teamRole] = await db.insert(accessRoles).values({
      code: "race-team-" + suffix, name: "Synthetic team role", defaultScope: "equipe",
    }).$returningId();
    const [viewPermission] = await db.select({ id: accessPermissions.id })
      .from(accessPermissions).where(eq(accessPermissions.code, "occurrences.view")).limit(1);
    await db.insert(rolePermissions).values({ roleId: teamRole.id, permissionId: viewPermission.id });
    await assignUserRole({ userId: f.other.id, roleId: adminRole.id, organizationId: org.id, actorUserId: f.target.id });
    const original = await assignUserRole({ userId: f.target.id, roleId: operatorRole.id, organizationId: org.id, actorUserId: f.other.id });
    const actorSession = identity(f.other.id);
    const targetSession = identity(f.target.id);
    await registerLocalAuthSession(actorSession, syntheticHash);
    await registerLocalAuthSession(targetSession, syntheticHash);
    const [independentAdmin] = await db.insert(users).values({ openId: "race-admin-" + suffix }).$returningId();
    const before = await assignments(f.target.id);
    const beforeAudit = await auditCount(f.other.id);
    const requestedRoleId = change === "team" ? teamRole.id : operatorRole.id;
    const requestedScope = { organizationId: org.id, teamId: change === "team" ? team.id : undefined };
    expect(await reviewAdministrativeDelegation(db, {
      identity: actorSession, targetUserId: f.target.id, operation: "assign",
      roleId: requestedRoleId, scope: requestedScope,
    })).toBe("allow_organization_review");
    for (let i = 0; i < 2; i++) {
      const client = await createConnection(settings());
      clients.push(client);
      await client.query("SET SESSION time_zone = '+00:00'");
      await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await client.query("SET SESSION innodb_lock_wait_timeout = 12");
    }
    const thread = async (client: Connection) => {
      const [rows] = await client.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      return Number(rows[0].id);
    };
    const ids = await Promise.all([thread(connection!), thread(clients[0]), thread(clients[1])]);
    expect(new Set(ids).size).toBe(3);
    const delegate = () => assignUserRoleWithDelegation({
      userId: f.target.id, roleId: requestedRoleId, ...requestedScope, actorUserId: f.other.id,
    }, actorSession);
    const isTeamLock = (query: string) => {
      const normalized = query.toLowerCase();
      return normalized.includes("from `teams`") && normalized.includes("for update");
    };
    // For the team case use a synthetic direct row mutation, not a claim
    // about a production team-management API. It holds the same DB lock.
    const replaceActor = async () => {
      if (change === "catalog") return updateAccessRole({
        roleId: adminRole.id, permissionIds: [viewPermission.id], actorUserId: independentAdmin.id,
      });
      if (change === "team") {
        const { getDb } = await import("./dbLegacy");
        const currentDb = await getDb();
        if (!currentDb) throw new Error("Missing test DB");
        return currentDb.transaction(async tx => {
          await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, team.id)).for("update");
          await tx.update(teams).set({ active: false }).where(eq(teams.id, team.id));
        });
      }
      return assignUserRole({
        userId: f.other.id, roleId: f.newRole.id, actorUserId: independentAdmin.id,
      });
    };
    gate = pauseAtUserLock(clients[0], change === "team" ? isTeamLock : isUserLock);
    setDbForTesting(gate.database);
    firstDone = Promise.allSettled([first === "delegation" ? delegate() : replaceActor()]);
    await deadline(gate.locked.promise, "first administrative transaction holds authorization lock");
    setDbForTesting(drizzle({ client: clients[1] }));
    secondDone = Promise.allSettled([first === "delegation" ? replaceActor() : delegate()]);
    await observeWaitingUserLock(ids[2], change === "team" ? isTeamLock : isUserLock);
    gate.release.resolve();
    const [initial] = await firstDone;
    const [contender] = await secondDone;
    expect(initial.status).toBe("fulfilled");
    setDbForTesting(db);
    expect(await isLocalAuthSessionActive(actorSession)).toBe(change === "team");
    expect((await assignments(f.other.id)).filter(row => row.active).map(row => row.roleId))
      .toEqual([change === "actor_replacement" ? f.newRole.id : adminRole.id]);
    if (change === "catalog") {
      expect(await db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions)
        .where(eq(rolePermissions.roleId, adminRole.id))).toEqual([{ permissionId: viewPermission.id }]);
    }
    if (change === "team") {
      expect(await db.select({ active: teams.active }).from(teams).where(eq(teams.id, team.id))).toEqual([{ active: false }]);
    }
    if (first === "actor_replacement") {
      expect(contender.status).toBe("rejected");
      if (contender.status === "rejected")
        expect(contender.reason).toMatchObject({ message: "Delegação administrativa não autorizada." });
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      expect(await auditCount(f.other.id)).toBe(beforeAudit);
      if (change === "catalog") {
        // A new valid session is not enough when roles.assign was removed.
        const renewed = identity(f.other.id);
        await registerLocalAuthSession(renewed, syntheticHash);
        expect(await isLocalAuthSessionActive(renewed)).toBe(true);
        await expect(assignUserRoleWithDelegation({
          userId: f.target.id, roleId: requestedRoleId, ...requestedScope, actorUserId: f.other.id,
        }, renewed)).rejects.toThrow("Delegação administrativa não autorizada");
        expect(await assignments(f.target.id)).toEqual(before);
        expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
        expect(await auditCount(f.other.id)).toBe(beforeAudit);
      }
    } else {
      expect(contender.status).toBe("fulfilled");
      const rows = await assignments(f.target.id);
      expect(rows.filter(row => row.active)).toMatchObject([{ roleId: operatorRole.id, organizationId: org.id }]);
      expect(rows.find(row => row.id === original.id)).toMatchObject({ active: false, activeUserId: null });
      expect(rows).toHaveLength(before.length + 1);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(false);
      expect(await auditCount(f.other.id)).toBe(beforeAudit + 1);
    }
  } finally {
    gate?.release.resolve();
    await Promise.all([firstDone, secondDone].filter(Boolean));
    setDbForTesting(db);
    for (const client of clients) {
      await client.rollback().catch(() => {});
      await client.end().catch(() => {});
    }
    await db.delete(accessRoles).where(eq(accessRoles.id, adminRole.id));
  }
}

type Probe = { child: ChildProcess; port: number; pid: number };

async function stopProbe(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    let hardTimeout: ReturnType<typeof setTimeout> | undefined;
    const exited = () => {
      clearTimeout(force);
      clearTimeout(hardTimeout);
      resolve();
    };
    const force = setTimeout(() => {
      child.kill("SIGKILL");
      hardTimeout = setTimeout(() => {
        child.removeListener("exit", exited);
        reject(new Error("R004 probe did not exit"));
      }, 2_000);
    }, 3_000);
    child.once("exit", exited);
    child.kill("SIGTERM");
  });
}

async function startProbe(delegation = false, invalid = false, browserDist = process.env.AXE_V8_BROWSER_DIST): Promise<Probe> {
  // Explicitly pass only the isolated test configuration. Never inherit the
  // application database, production credentials, or external integrations.
  settings();
  const child = fork(fileURLToPath(new URL("./test/r004HttpProbe.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "test",
      AXE_RUNTIME_ENV: "homologation",
      AXE_R004_MYSQL_TESTS: "true",
      ...(delegation ? { AXE_DEPLOYMENT_STAGE: invalid ? "production" : "homologation", AXE_DELEGATION_HOMOLOGATION_ENABLED: "true" } : {}),
      AXE_R004_MYSQL_TEST_DATABASE_URL: process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
      DATABASE_URL: process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
      JWT_SECRET: process.env.JWT_SECRET,
      ...(process.env.AXE_V8_TLS_DIR ? { AXE_V8_TLS_DIR: process.env.AXE_V8_TLS_DIR } : {}),
      ...(browserDist ? { AXE_V8_BROWSER_DIST: browserDist } : {}),
    },
  });
  try {
    return await new Promise<Probe>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        child.removeListener("message", ready);
        child.removeListener("exit", exited);
        child.removeListener("error", failed);
      };
      const failed = () => {
        cleanup();
        reject(new Error("R004 probe startup failed"));
      };
      const exited = () => failed();
      const ready = (message: unknown) => {
        if (!message || typeof message !== "object") return;
        const info = message as { type?: string; port?: number; pid?: number };
        if (info.type !== "ready" || !Number.isInteger(info.port) ||
            info.port! < 1 || info.port! > 65535 || info.pid !== child.pid) return;
        cleanup();
        resolve({ child, port: info.port!, pid: info.pid! });
      };
      const timeout = setTimeout(failed, 10_000);
      child.on("message", ready);
      child.once("exit", exited);
      child.once("error", failed);
    });
  } catch (error) {
    if (child.pid) await stopProbe(child);
    throw error;
  }
}

async function probeRequest(probe: Probe, procedure: "identity" | "guarded" | "logout",
  token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = COOKIE_NAME + "=" + token;
  const write = procedure !== "identity";
  if (write) headers["content-type"] = "application/json";
  const response = await fetch((process.env.AXE_V8_TLS_DIR ? "https://127.0.0.1:" : "http://127.0.0.1:") + probe.port + "/trpc/" + procedure, {
    method: write ? "POST" : "GET",
    headers,
    ...(write ? { body: JSON.stringify({ json: null }) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  const body = await response.json() as { result?: { data?: { json?: unknown } } };
  return { status: response.status, data: body.result?.data?.json };
}

async function crossProcessCase() {
  const f = await fixture();
  const token = await createLocalSessionToken(f.target.id, syntheticHash);
  const otherToken = await createLocalSessionToken(f.other.id, syntheticHash);
  const children = new Set<ChildProcess>();
  const start = async () => {
    const probe = await startProbe();
    children.add(probe.child);
    return probe;
  };
  try {
    let a = await start();
    const b = await start();
    expect(new Set([process.pid, a.pid, b.pid]).size).toBe(3);
    for (const node of [a, b]) {
      expect(await probeRequest(node, "identity", token)).toEqual({
        status: 200, data: { userId: f.target.id },
      });
      expect(await probeRequest(node, "guarded", token)).toEqual({
        status: 200, data: { allowed: true },
      });
      expect((await probeRequest(node, "identity")).status).toBe(401);
      const [header, payload, signature] = token.split(".");
      const invalid = [header, payload, (signature[0] === "A" ? "B" : "A") + signature.slice(1)].join(".");
      expect((await probeRequest(node, "identity", invalid)).status).toBe(401);
    }

    await assignUserRole({
      userId: f.target.id, roleId: f.newRole.id, actorUserId: f.other.id,
    });
    for (const node of [a, b]) {
      expect((await probeRequest(node, "identity", token)).status).toBe(401);
      expect((await probeRequest(node, "guarded", token)).status).toBe(401);
      expect(await probeRequest(node, "identity", otherToken)).toEqual({
        status: 200, data: { userId: f.other.id },
      });
    }

    await stopProbe(a.child);
    children.delete(a.child);
    a = await start();
    expect((await probeRequest(a, "identity", token)).status).toBe(401);
    expect((await probeRequest(a, "guarded", token)).status).toBe(401);
    const fresh = await createLocalSessionToken(f.target.id, syntheticHash);
    for (const node of [a, b]) {
      expect(await probeRequest(node, "identity", fresh)).toEqual({
        status: 200, data: { userId: f.target.id },
      });
      expect((await probeRequest(node, "guarded", fresh)).status).toBe(200);
    }

    // Logout through B must also invalidate replay against A.
    expect(await probeRequest(b, "logout", fresh)).toEqual({
      status: 200, data: { revoked: true },
    });
    for (const node of [a, b]) {
      expect((await probeRequest(node, "identity", fresh)).status).toBe(401);
      expect((await probeRequest(node, "guarded", fresh)).status).toBe(401);
      expect((await probeRequest(node, "identity", otherToken)).status).toBe(200);
    }
  } finally {
    const stopped = await Promise.allSettled([...children].map(stopProbe));
    expect(stopped.every(result => result.status === "fulfilled")).toBe(true);
  }
}

// PWA consumer contract against the actual central router and MySQL.
// Cookies and credential material are synthetic and never printed.
async function centralRequest(probe: Probe, procedure: string, options: {
  cookie?: string; tenant?: string; mutation?: boolean; input?: unknown; crossSite?: boolean;
} = {}) {
  const base = (process.env.AXE_V8_TLS_DIR ? "https://127.0.0.1:" : "http://127.0.0.1:") + probe.port;
  const url = new URL(base + "/api/trpc/" + procedure);
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.tenant !== undefined) headers["x-organization-id"] = options.tenant;
  const input = JSON.stringify(superjson.serialize(options.input ?? null));
  if (options.mutation) {
    headers["content-type"] = "application/json";
    headers.origin = options.crossSite ? "http://untrusted.invalid" : base;
    headers["sec-fetch-site"] = options.crossSite ? "cross-site" : "same-origin";
  } else {
    url.searchParams.set("input", input);
  }
  const response = await fetch(url, {
    method: options.mutation ? "POST" : "GET", headers,
    ...(options.mutation ? { body: input } : {}),
    redirect: "error", signal: AbortSignal.timeout(5_000),
  });
  const body = await response.json() as { result?: { data?: ReturnType<typeof superjson.serialize> } };
  return {
    status: response.status,
    data: body.result?.data === undefined ? undefined : superjson.deserialize(body.result.data),
    setCookie: response.headers.get("set-cookie"),
  };
}

// F284: real opt-in Mobile build + authenticated rootRouter + disposable MySQL.
async function durableMobileBrowserCase() {
  if (!process.env.AXE_F284_BROWSER_DIST || !process.env.AXE_FIELD_BROWSER) throw new Error("F284 lab browser inputs missing");
  const suffix = randomUUID().replace(/-/g, "").slice(0, 20);
  const username = "r004-f284-" + suffix;
  const password = "R004-only-" + randomBytes(18).toString("hex");
  const passwordHash = await hashLocalPassword(password);
  const [org] = await db.insert(organizations).values({code:"f284-ui-"+suffix,name:"Synthetic F284 UI"}).$returningId();
  const [team] = await db.insert(teams).values({code:"f284-ui-"+suffix,name:"Synthetic team",agency:"Test only",organizationId:org.id}).$returningId();
  const [agent] = await db.insert(users).values({openId:username,username,passwordHash,operationalRole:"agente",teamId:team.id}).$returningId();
  const [role] = await db.insert(accessRoles).values({code:"f284-ui-"+suffix,name:"Synthetic F284 role",defaultScope:"equipe"}).$returningId();
  for(const code of ["occurrences.view","occurrences.transition"]){
    const [existing]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
    const permission=existing??(await db.insert(accessPermissions).values({code,resource:"occurrences",action:code.split(".")[1]}).$returningId())[0];
    await db.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
  }
  await assignUserRole({userId:agent.id,organizationId:org.id,teamId:team.id,actorUserId:agent.id,roleId:role.id});
  const fixtureSession=identity(agent.id);
  await registerLocalAuthSession(fixtureSession,passwordHash);
  const field=await createIncidentForTenant(org.id,{actorUserId:agent.id,session:fixtureSession,
    category:"Synthetic F284 browser",priority:"media",origin:"central",description:"Synthetic isolated fixture",address:"Synthetic address",latitude:0,longitude:0});
  const dispatched=await assignTeamToIncident({incidentId:field.id,teamId:team.id,actorUserId:agent.id,session:fixtureSession});
  const probe=await startProbe(false,false,process.env.AXE_F284_BROWSER_DIST);
  let stage="launch";let browser:any;
  try{
    const {chromium}=await import(process.env.AXE_FIELD_BROWSER);
    browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
    const origin="http://127.0.0.1:"+probe.port;
    const context=await browser.newContext({serviceWorkers:"block",viewport:{width:412,height:915}});
    await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
    const page=await context.newPage();page.setDefaultTimeout(12000);
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    const key="dispatch.offline.agent.v1.durable-transitions";
    const items=()=>page.evaluate((k:string)=>JSON.parse(localStorage.getItem(k)??"null")?.items??[],key);
    const posts:any[]=[];let delivered=0;
    const routeUrl=origin+"/api/trpc/incidents.transitionDurable";
    await page.route(routeUrl,async(route:any)=>{
      if(route.request().method()!=="POST"){await route.continue();return;}
      posts.push(superjson.deserialize(route.request().postDataJSON()));
      const response=await route.fetch({maxRetries:0,maxRedirects:0});
      delivered=response.status();
      if(posts.length===1)await route.abort("failed");else await route.fulfill({response});
    });
    stage="login and accept";
    await page.goto(origin+"/");
    await page.locator('input[autocomplete="username"]').fill(username);
    await page.locator('input[autocomplete="current-password"]').fill(password);
    await button("Entrar").click();
    await button("Despachos").click();
    await page.locator("button.incident-card").filter({hasText:field.code}).click();
    await button("Aceitar despacho").click();
    await button("Abrir fila de laboratório").click();
    stage="stage pending transition";
    await button("Editar anotação (0 caracteres)").click();
    await page.locator(".note-label textarea").fill("Synthetic F284 browser note");
    await button("Voltar ao atendimento").click();
    await button("Guardar: Em atendimento").click();
    await button("Confirmar envio").waitFor();
    const before=await items();expect(before).toHaveLength(1);
    const uuid=before[0].command.commandId;expect(uuid).toMatch(/^[0-9a-f-]{36}$/);expect(posts).toHaveLength(0);
    stage="offline then manually transmit and lose ACK";
    await context.setOffline(true);
    await page.waitForFunction(()=>navigator.onLine===false);
    await page.waitForFunction(()=>[...document.querySelectorAll("button")].some(e=>e.textContent==="Confirmar envio"&&e.disabled));
    expect((await items())[0].command.commandId).toBe(uuid);
    await context.setOffline(false);
    page.once("dialog",(dialog:any)=>dialog.accept());
    await button("Confirmar envio").click();
    await page.getByText("Resultado não confirmado. O UUID original será mantido enquanto válido.",{exact:true}).waitFor();
    expect(delivered).toBe(200);expect(posts).toHaveLength(1);
    expect((await items())[0].attempt).toBe("sent-unknown");
    const [applied]=await db.select().from(incidents).where(eq(incidents.id,field.id));
    expect(applied).toMatchObject({status:"em_atendimento",statusRevision:dispatched.statusRevision+2});
    expect(await db.select().from(incidentTransitionCommandReceipts).where(eq(incidentTransitionCommandReceipts.commandId,uuid))).toHaveLength(1);
    stage="reload and manually replay same UUID";
    await page.reload();await button("Abrir atendimento").click();await button("Abrir fila de laboratório").click();
    await button("Confirmar envio").waitFor();
    expect((await items())[0].command.commandId).toBe(uuid);expect(posts).toHaveLength(1);
    page.once("dialog",(dialog:any)=>dialog.accept());
    await button("Confirmar envio").click();
    await page.getByText("Recibo confirmado pela central.",{exact:true}).waitFor();
    await page.waitForFunction((k:string)=>JSON.parse(localStorage.getItem(k)??"null")?.items?.length===0,key);
    expect(delivered).toBe(200);expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);
    const [after]=await db.select().from(incidents).where(eq(incidents.id,field.id));
    expect(after).toMatchObject({status:"em_atendimento",statusRevision:applied.statusRevision});
    expect(await db.select().from(incidentTransitionCommandReceipts).where(eq(incidentTransitionCommandReceipts.commandId,uuid))).toHaveLength(1);
    expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,field.id),eq(incidentEvents.nextStatus,"em_atendimento")))).toHaveLength(1);
    console.log("AXD_F284_MOBILE_MYSQL_UI_PASS");
  }catch{
    throw new Error("AXD_F284_MOBILE_MYSQL_UI_FAIL stage="+stage);
  }finally{
    try{await browser?.close();}finally{await stopProbe(probe.child);}
  }
}

async function pwaCase() {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
  const username = "r004-pwa-" + suffix;
  const password = "R004-only-" + randomBytes(18).toString("hex");
  const passwordHash = await hashLocalPassword(password);
  const [orgA] = await db.insert(organizations).values({
    code: "r004-a-" + suffix, name: "Synthetic PWA tenant A",
  }).$returningId();
  const [orgB] = await db.insert(organizations).values({
    code: "r004-b-" + suffix, name: "Synthetic PWA tenant B",
  }).$returningId();
  const [team] = await db.insert(teams).values({
    code: "r004-t-" + suffix, name: "Synthetic PWA team",
    agency: "Test only", organizationId: orgA.id,
  }).$returningId();
  const [agent] = await db.insert(users).values({
    openId: username, username, passwordHash, operationalRole: "agente", teamId: team.id,
  }).$returningId();
  const [role] = await db.insert(accessRoles).values({
    code: "r004-pwa-role-" + suffix, name: "Synthetic PWA role", defaultScope: "equipe",
  }).$returningId();
  const [replacement] = await db.insert(accessRoles).values({
    code: "r004-pwa-new-" + suffix, name: "Synthetic replacement", defaultScope: "equipe",
  }).$returningId();
  for (const code of ["occurrences.view", "occurrences.transition"]) {
    const [existing] = await db.select({ id: accessPermissions.id })
      .from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
    const permission = existing ?? (await db.insert(accessPermissions).values({
      code, resource: "occurrences", action: code.split(".")[1],
    }).$returningId())[0];
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
  }
  const scope = { userId: agent.id, organizationId: orgA.id, teamId: team.id, actorUserId: agent.id };
  await assignUserRole({ ...scope, roleId: role.id });
  const a = await startProbe();
  let b: Probe | undefined;
  try {
    b = await startProbe();
    const login = await centralRequest(a, "auth.login", { mutation: true, input: { username, password } });
    expect(login.status).toBe(200);
    expect(Boolean(login.setCookie?.includes("HttpOnly"))).toBe(true);
    expect(Boolean(login.setCookie?.includes("SameSite=Lax"))).toBe(true);
    if (process.env.AXE_V8_TLS_DIR) {
      expect(login.setCookie).toMatch(/;\s*Secure(?:;|$)/i);
      const {request} = await import("node:https");
      const untrusted = new Promise<void>((resolve,reject)=>{
        const req = request({hostname:"127.0.0.1",port:a.port,path:"/api/trpc/auth.me",ca:[],rejectUnauthorized:true},res=>{res.resume();resolve();});
        req.on("error",reject);req.setTimeout(5000,()=>req.destroy(new Error("TLS timeout")));req.end();
      });
      await expect(untrusted).rejects.toThrow(/certificate|self.signed|issuer/i);
    }
    const cookie = login.setCookie?.split(";")[0];
    if (!cookie || !cookie.startsWith(COOKIE_NAME + "=")) throw new Error("PWA test cookie missing");
    const authorized = { cookie, tenant: String(orgA.id) };
    const foreign = { cookie, tenant: String(orgB.id) };
    // auth.me is public and returns null after revocation, not 401.
    const currentUser = await centralRequest(b, "auth.me", authorized);
    expect(currentUser.status).toBe(200);
    expect(currentUser.data).toHaveProperty("id", agent.id);
    expect(Object.keys(currentUser.data as object).sort()).toEqual([
      "active", "createdAt", "email", "id", "lastSignedIn", "loginMethod", "name",
      "openId", "operationalRole", "role", "teamId", "updatedAt", "username",
    ].sort());
    for (const key of ["passwordHash", "failedLoginAttempts", "lockedUntil"]) {
      expect(Object.hasOwn(currentUser.data as object, key)).toBe(false);
      expect(Object.hasOwn(login.data as object, key)).toBe(false);
    }
    expect(JSON.stringify(currentUser.data).includes(passwordHash)).toBe(false);
    expect(JSON.stringify(login.data).includes(passwordHash)).toBe(false);
    // A PWA account without users.view must not access administration.
    expect((await centralRequest(b, "administration.users", authorized)).status).toBe(403);
    expect((await centralRequest(b, "access.users", {
      ...authorized, input: { page: 1, pageSize: 10 },
    })).status).toBe(403);
    const selection = await centralRequest(b, "tenant.selection", authorized);
    expect(selection.status).toBe(200);
    expect(selection.data).toMatchObject({
      organizations: [{ id: orgA.id }], activeOrganizationId: orgA.id, requiresSelection: false,
    });
    const access = await centralRequest(b, "access.me", authorized);
    expect(access.status).toBe(200);
    expect(access.data).toHaveProperty("permissions", expect.arrayContaining(["occurrences.view"]));
    // Expired, correctly signed JWT with a matching persistent record must
    // still be denied. No production credentials or raw tokens are logged.
    const expiredAt = Math.floor(Date.now() / 1000) - 60;
    const expiredJti = randomBytes(32).toString("hex");
    const expiredIdentity={userId:agent.id,jti:expiredJti,expiresAt:new Date(expiredAt*1000)};
    // Production registration must reject an already expired credential.
    await expect(registerLocalAuthSession(expiredIdentity,passwordHash)).rejects.toThrow("Sessão expirada");
    const expiredHash=hashLocalSessionId(expiredJti);
    expect(await db.select().from(localAuthSessions).where(eq(localAuthSessions.sessionHash,expiredHash))).toHaveLength(0);
    // Simulate a token issued in the past that has since expired; only the
    // isolated test fixture may seed this historical registry row directly.
    await db.insert(localAuthSessions).values({
      sessionHash:expiredHash,userId:agent.id,expiresAt:expiredIdentity.expiresAt,
      createdAt:new Date((expiredAt-60)*1000),
    });
    const expiredJwt = await new SignJWT({ userId: agent.id, kind: "local" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer("axe-dispatch-local").setAudience("axe-dispatch")
      .setJti(expiredJti).setIssuedAt(expiredAt - 60).setExpirationTime(expiredAt)
      .sign(new TextEncoder().encode(process.env.JWT_SECRET));
    expect((await centralRequest(b, "tenant.selection", {
      cookie: COOKIE_NAME + "=" + expiredJwt, tenant: String(orgA.id),
    })).status).toBe(401);
    const list = { page: 1, pageSize: 10 };
    expect((await centralRequest(b, "incidents.list", { ...authorized, input: list })).status).toBe(200);
    expect((await centralRequest(b, "incidents.list", { ...foreign, input: list })).status).toBe(403);
    expect((await centralRequest(b, "tenant.selection", { cookie, tenant: "0" })).status).toBe(400);

    // Central/Mobile CAS regression through the two real HTTP processes.
    // The synthetic fixture prepares dispatches only in the dedicated schema.
    const dispatchSession=identity(agent.id);
    await registerLocalAuthSession(dispatchSession,passwordHash);
    // AXD-TEST-000004: isolated completion fixture. Do not grant closure to
    // the normal dispatch scenario, which must remain active for replay tests.
    const closing=await createIncidentForTenant(orgA.id,{
      actorUserId:agent.id,session:dispatchSession,category:"Synthetic field closure",
      priority:"media",origin:"central",description:"Synthetic closure fixture",
      address:"Synthetic address",latitude:-27,longitude:-48,
    });
    const sent=await assignTeamToIncident({incidentId:closing.id,teamId:team.id,
      actorUserId:agent.id,session:dispatchSession});
    expect((await centralRequest(a,"incidents.respondToAssignment",{...authorized,mutation:true,
      input:{incidentId:closing.id,accepted:true,expectedStatusRevision:sent.statusRevision}})).status).toBe(200);
    const change=(node:Probe,expectedStatus:string,nextStatus:string,revision:number)=>
      centralRequest(node,"incidents.transition",{...authorized,mutation:true,input:{
        incidentId:closing.id,expectedStatus,nextStatus,expectedStatusRevision:revision,note:"Synthetic field action",
      }});
    expect((await change(b,"aceita","em_atendimento",sent.statusRevision+1)).status).toBe(200);
    const [started]=await db.select().from(incidents).where(eq(incidents.id,closing.id));
    expect(started.startedAt).toBeInstanceOf(Date);
    // Ensure second-resolution timestamps cannot mask a rewritten start.
    const firstStart=new Date("2026-01-01T12:00:00Z");
    await db.update(incidents).set({startedAt:firstStart}).where(eq(incidents.id,closing.id));
    expect((await change(a,"em_atendimento","pausada",sent.statusRevision+2)).status).toBe(200);
    expect((await change(b,"pausada","em_atendimento",sent.statusRevision+3)).status).toBe(200);
    const finish=(node:Probe)=>change(node,"em_atendimento","concluida",sent.statusRevision+4);
    expect((await finish(a)).status).toBe(403);
    const [existingClose]=await db.select({id:accessPermissions.id}).from(accessPermissions)
      .where(eq(accessPermissions.code,"occurrences.close")).limit(1);
    const closeRule=existingClose??(await db.insert(accessPermissions).values({
      code:"occurrences.close",resource:"occurrences",action:"close",
    }).$returningId())[0];
    await db.insert(rolePermissions).values({roleId:role.id,permissionId:closeRule.id});
    try{
      const results=await Promise.all([finish(a),finish(b)]);
      expect(results.map(x=>x.status).sort((x,y)=>x-y)).toEqual([200,409]);
      const [done]=await db.select().from(incidents).where(eq(incidents.id,closing.id));
      expect(done).toMatchObject({status:"concluida",statusRevision:sent.statusRevision+5,
        startedAt:firstStart,closedByUserId:agent.id,closeSummary:"Synthetic field action"});
      expect(done.completedAt).toBeInstanceOf(Date);
      // AXD-TEST-000005: compiled field PWA, real HTTP and disposable MySQL.
      if(process.env.AXE_FIELD_BROWSER){
        const field=await createIncidentForTenant(orgA.id,{
          actorUserId:agent.id,session:dispatchSession,category:"Synthetic browser field cycle",
          priority:"media",origin:"central",description:"Synthetic field cycle",
          address:"Synthetic address",latitude:-27,longitude:-48,
        });
        const dispatched=await assignTeamToIncident({incidentId:field.id,teamId:team.id,
          actorUserId:agent.id,session:dispatchSession});
        const {chromium}=await import(process.env.AXE_FIELD_BROWSER);
        const browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
        let stage="login";
        const statuses:number[]=[];
        try{
          const origin="http://127.0.0.1:"+a.port;
          const context=await browser.newContext({serviceWorkers:"block",viewport:{width:412,height:915}});
          await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
          const page=await context.newPage();
          page.setDefaultTimeout(10000);
          page.on("response",(res:any)=>{if(res.url().startsWith(origin+"/api/trpc/"))statuses.push(res.status());});
          const button=(name:string)=>page.getByRole("button",{name,exact:true});
          await page.goto(origin+"/");
          await page.locator('input[autocomplete="username"]').fill(username);
          await page.locator('input[autocomplete="current-password"]').fill(password);
          await button("Entrar").click();
          const org=page.locator("#organization");
          await org.waitFor();
          if(await org.inputValue()!==String(orgA.id))await org.selectOption(String(orgA.id));
          stage="assignment";
          await page.locator("button.incident-card").filter({hasText:field.code}).click();
          const note=page.locator("textarea.note-input, .note-label textarea");
          const act=async(label:string,procedure:string,revision:number,expectedHttp=200)=>{
            const [response]=await Promise.all([
              page.waitForResponse((r:any)=>r.url().split("?")[0]===origin+"/api/trpc/incidents."+procedure && r.request().method()==="POST"),
              button(label).click(),
            ]);
            expect(response.status()).toBe(expectedHttp);
            const input=superjson.deserialize<{incidentId:number;expectedStatusRevision:number}>(response.request().postDataJSON());
            expect(input.incidentId).toBe(field.id);
            expect(input.expectedStatusRevision).toBe(revision);
          };
          stage="accept";
          await act("Aceitar despacho","respondToAssignment",dispatched.statusRevision);
          stage="start";
          await note.fill("Synthetic start");
          await act("Iniciar/Retomar","transition",dispatched.statusRevision+1);
          await button("Pausar").waitFor();
          // Lost ACK after a real commit: forward exactly one browser POST to
          // Central, then drop its response before it reaches the field client.
          stage="pause with lost response";
          const pauseEvents=()=>db.select().from(incidentEvents).where(and(
            eq(incidentEvents.incidentId,field.id),eq(incidentEvents.nextStatus,"pausada")));
          const transitionAudits=()=>db.select().from(auditLogs).where(and(
            eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,field.id),
            eq(auditLogs.action,"status_transition")));
          const beforePauseEvents=(await pauseEvents()).length;
          const beforePauseAudits=(await transitionAudits()).length;
          const transitionUrl=origin+"/api/trpc/incidents.transition";
          let pausePosts=0;
          let upstreamStatus:number|undefined;
          let pauseInput:{incidentId:number;expectedStatusRevision:number;nextStatus:string}|undefined;
          await page.route(transitionUrl+"*",async(route:any)=>{
            if(route.request().method()!=="POST"){await route.continue();return;}
            pausePosts++;
            if(pausePosts===1){
              pauseInput=superjson.deserialize<{incidentId:number;expectedStatusRevision:number;nextStatus:string}>(route.request().postDataJSON());
              const committed=await route.fetch({maxRedirects:0,maxRetries:0});
              upstreamStatus=committed.status();
              await committed.dispose();
            }
            // Any accidental second POST is counted and blocked, not replayed.
            await route.abort("failed");
          });
          try{
            await note.fill("Synthetic pause with lost response");
            await button("Pausar").click();
            await page.getByText("Resultado da ação não confirmado. Consulte a central antes de tentar novamente.",{exact:true}).waitFor();
            expect(upstreamStatus).toBe(200);
            expect(pauseInput).toMatchObject({incidentId:field.id,expectedStatusRevision:dispatched.statusRevision+2,nextStatus:"pausada"});
            const [committedPause]=await db.select().from(incidents).where(eq(incidents.id,field.id));
            expect(committedPause).toMatchObject({status:"pausada",statusRevision:dispatched.statusRevision+3});
            await button("Iniciar/Retomar").waitFor();
            await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>(".note-label textarea")?.value==="");
            expect(await button("Iniciar/Retomar").isDisabled()).toBe(true);
            // The operator explicitly re-reads the committed state; no mutation
            // is replayed and a new action needs a new note.
            await Promise.all([
              page.waitForResponse((response:any)=>response.url().startsWith(origin+"/api/trpc/incidents.list")&&response.request().method()==="GET"&&response.status()===200),
              button("Atualizar").click(),
            ]);
            expect(pausePosts).toBe(1);
            expect(await pauseEvents()).toHaveLength(beforePauseEvents+1);
            expect(await transitionAudits()).toHaveLength(beforePauseAudits+1);
            const [reconciledPause]=await db.select().from(incidents).where(eq(incidents.id,field.id));
            expect(reconciledPause).toMatchObject({status:"pausada",statusRevision:dispatched.statusRevision+3});
            console.log("AXD_LOST_ACK_NO_REPLAY_PASS");
          }finally{await page.unroute(transitionUrl+"*");}
          stage="resume";
          await note.fill("Synthetic resume");
          await act("Iniciar/Retomar","transition",dispatched.statusRevision+3);
          await button("Concluir").waitFor();
          stage="remote revision";
          await note.fill("Synthetic obsolete draft");
          for(const [expectedStatus,nextStatus,delta] of [
            ["em_atendimento","pausada",4],["pausada","em_atendimento",5],
          ] as const){
            const remote=await centralRequest(b,"incidents.transition",{...authorized,mutation:true,input:{
              incidentId:field.id,expectedStatus,nextStatus,expectedStatusRevision:dispatched.statusRevision+delta,
              note:"Synthetic remote revision",
            }});
            expect(remote.status).toBe(200);
          }
          await button("Atualizar").click();
          await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>(".note-label textarea")?.value==="");
          expect(await button("Concluir").isDisabled()).toBe(true);
          // AXD-TEST-000006: the denied write must leave no transition or audit trail of success.
          stage="bind required form";
          const owner={tenantId:orgA.id,createdByUserId:agent.id};
          const [template]=await db.insert(formTemplates).values({
            ...owner,code:"closure-"+randomUUID(),name:"Synthetic closure",status:"active",
          }).$returningId();
          const definition={schemaVersion:1 as const,title:"Fechamento",fields:[{
            id:"x",key:"x",label:"Relatório",type:"short_text" as const,required:false,
            requiredOnStatuses:["concluida" as const],
          }]};
          const [version]=await db.insert(formVersions).values({
            ...owner,formId:template.id,version:1,status:"published",definition,
            definitionHash:createHash("sha256").update(JSON.stringify(definition)).digest("hex"),
          }).$returningId();
          const binding={...owner,formId:template.id,formVersionId:version.id,
            contextType:"incident" as const,contextId:String(field.id)};
          await db.insert(formBindings).values(binding);
          const audits=()=>db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),
            eq(auditLogs.resourceId,field.id),eq(auditLogs.action,"status_transition")));
          const beforeCount=(await audits()).length;
          stage="deny missing form";
          await note.fill("Synthetic rejected closure");
          page.once("dialog",(dialog:any)=>dialog.accept());
          await act("Concluir","transition",dispatched.statusRevision+6,412);
          await page.getByText("Conclusão bloqueada. Regularize o formulário obrigatório na central e atualize os dados.",{exact:true}).waitFor();
          const [unchanged]=await db.select().from(incidents).where(eq(incidents.id,field.id));
          expect(unchanged).toMatchObject({status:"em_atendimento",statusRevision:dispatched.statusRevision+6,
            completedAt:null,closedByUserId:null,closeSummary:null});
          expect(await audits()).toHaveLength(beforeCount);
          expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,field.id),
            eq(incidentEvents.nextStatus,"concluida")))).toHaveLength(0);
          stage="regularize synthetic form";
          await db.insert(formSubmissions).values({...binding,status:"submitted",answers:{x:"Relatório completo"},
            submittedByUserId:agent.id,submittedAt:new Date()});
          await button("Atualizar").click();
          await page.locator("textarea:enabled").first().waitFor();
          stage="finish";
          await note.fill("Synthetic browser completion");
          page.once("dialog",(dialog:any)=>dialog.accept());
          await act("Concluir","transition",dispatched.statusRevision+6);
          await page.getByText("Ação registrada. Situação atualizada com dados do servidor.",{exact:true}).waitFor();
          const [saved]=await db.select().from(incidents).where(eq(incidents.id,field.id));
          expect(saved).toMatchObject({status:"concluida",statusRevision:dispatched.statusRevision+7,
            closedByUserId:agent.id,closeSummary:"Synthetic browser completion"});
          expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,field.id),
            eq(incidentEvents.nextStatus,"concluida")))).toHaveLength(1);
          expect(await audits()).toHaveLength(beforeCount+1);
          console.log("AXD_CLOSURE_FORM_PASS");
          console.log("AXD_FIELD_UI_CYCLE_PASS");
        }catch{
          throw new Error("AXD_FIELD_UI_FAILED stage="+stage+" HTTP="+statuses.slice(-12).join(","));
        }finally{await browser.close();}
      }

      expect(await db.select().from(incidentEvents).where(and(
        eq(incidentEvents.incidentId,closing.id),eq(incidentEvents.nextStatus,"concluida"),
      ))).toHaveLength(1);
    }finally{
      await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId,role.id),
        eq(rolePermissions.permissionId,closeRule.id)));
    }
    const occurrence=await createIncidentForTenant(orgA.id,{
      actorUserId:agent.id,session:dispatchSession,
      category:"Synthetic redispatch CAS",priority:"media",origin:"central",
      description:"Synthetic dispatch fixture",address:"Synthetic address",
      latitude:-27,longitude:-48,
    });
    const assign={incidentId:occurrence.id,teamId:team.id,actorUserId:agent.id,session:dispatchSession};
    const firstDispatch=await assignTeamToIncident(assign);
    const respond=(node:Probe,revision:number,accepted:boolean)=>centralRequest(node,"incidents.respondToAssignment",{
      ...authorized,mutation:true,input:{incidentId:occurrence.id,accepted,expectedStatusRevision:revision},
    });
    expect((await respond(a,firstDispatch.statusRevision,false)).status).toBe(200);
    const secondDispatch=await assignTeamToIncident(assign);
    expect(secondDispatch.status).toBe("despachada");
    expect(secondDispatch.statusRevision).toBe(firstDispatch.statusRevision+2);
    // MySQL TIMESTAMP has second-level resolution: force an exact tie so
    // the newest assignment must be determined by the monotonic ID.
    await db.update(incidentAssignments).set({createdAt:new Date("2026-01-01T00:00:00Z")})
      .where(eq(incidentAssignments.incidentId,occurrence.id));
    expect((await respond(b,firstDispatch.statusRevision,true)).status).toBe(409);
    const [stillPending]=await db.select().from(incidents).where(eq(incidents.id,occurrence.id));
    expect(stillPending).toMatchObject({status:"despachada",statusRevision:secondDispatch.statusRevision});
    expect((await centralRequest(b,"incidents.respondToAssignment",{
      ...foreign,mutation:true,input:{incidentId:occurrence.id,accepted:true,expectedStatusRevision:secondDispatch.statusRevision},
    })).status).toBe(403);
    const competing=await Promise.all([
      respond(a,secondDispatch.statusRevision,true),
      respond(b,secondDispatch.statusRevision,true),
    ]);
    expect(competing.map(result=>result.status).sort((x,y)=>x-y)).toEqual([200,409]);
    const [accepted]=await db.select().from(incidents).where(eq(incidents.id,occurrence.id));
    expect(accepted).toMatchObject({status:"aceita",statusRevision:secondDispatch.statusRevision+1,assignedTeamId:team.id});
    const dispatchHistory=await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,occurrence.id));
    expect(dispatchHistory.sort((x,y)=>x.id-y.id).map(row=>row.status)).toEqual(["recusada","aceita"]);
    const acceptanceEvents=await db.select().from(incidentEvents).where(and(
      eq(incidentEvents.incidentId,occurrence.id),eq(incidentEvents.eventType,"dispatch_accepted"),
    ));
    expect(acceptanceEvents).toHaveLength(1);
    const acceptanceAudits=await db.select().from(auditLogs).where(and(
      eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,occurrence.id),eq(auditLogs.action,"assignment_accepted"),
    ));
    expect(acceptanceAudits).toHaveLength(1);

    // Competing status updates through two independent Central HTTP processes.
    const move=(node:Probe,expectedStatus:"aceita"|"em_atendimento"|"pausada",nextStatus:"em_atendimento"|"pausada",revision:number)=>centralRequest(node,"incidents.transition",{
      ...authorized,mutation:true,input:{incidentId:occurrence.id,expectedStatus,nextStatus,expectedStatusRevision:revision,note:"Synthetic field transition"},
    });
    const competingTransitions=await Promise.all([
      move(a,"aceita","em_atendimento",accepted.statusRevision),
      move(b,"aceita","em_atendimento",accepted.statusRevision),
    ]);
    expect(competingTransitions.map(result=>result.status).sort((x,y)=>x-y)).toEqual([200,409]);
    // Retry after a lost response: the same explicit CAS may not create a second event.
    expect((await move(b,"aceita","em_atendimento",accepted.statusRevision)).status).toBe(409);
    expect((await respond(a,secondDispatch.statusRevision,true)).status).toBe(409);
    const startedRevision=accepted.statusRevision+1;
    expect((await move(a,"em_atendimento","pausada",startedRevision)).status).toBe(200);
    expect((await move(b,"pausada","em_atendimento",startedRevision+1)).status).toBe(200);
    // Same visible status, different revision: stale pause must not write.
    expect((await move(a,"em_atendimento","pausada",startedRevision)).status).toBe(409);
    const [resumed]=await db.select().from(incidents).where(eq(incidents.id,occurrence.id));
    expect(resumed).toMatchObject({status:"em_atendimento",statusRevision:startedRevision+2});
    expect(await db.select().from(incidentEvents).where(and(
      eq(incidentEvents.incidentId,occurrence.id),eq(incidentEvents.eventType,"status_changed"),
    ))).toHaveLength(3);

    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,occurrence.id),eq(auditLogs.action,"status_transition"),
    ))).toHaveLength(3);

    const gps = { teamId: team.id, latitude: -27.0, longitude: -48.0, accuracyMeters: 10, capturedAt: new Date() };
    expect((await centralRequest(b, "teams.recordLocation", {
      ...authorized, mutation: true, input: gps, crossSite: true,
    })).status).toBe(403);
    expect((await centralRequest(b, "teams.recordLocation", {
      ...foreign, mutation: true, input: gps,
    })).status).toBe(403);
    // Reject stale/future/poor-quality captures without history or audit writes.
    const gpsNow=Math.floor(Date.now()/1000)*1000;
    for(const bad of [
      {...gps,capturedAt:new Date(gpsNow-180_000)},
      {...gps,capturedAt:new Date(gpsNow+120_000)},
      {...gps,accuracyMeters:251},
    ]){
      expect((await centralRequest(a,"teams.recordLocation",{...authorized,mutation:true,input:bad})).status).toBe(400);
    }
    await expect(recordTeamLocation({
      ...gps,userId:agent.id,session:dispatchSession,expectedTenantId:orgB.id,
    })).rejects.toThrow("O agente não possui ocorrência ativa sob sua responsabilidade.");
    const [otherGpsTeam]=await db.insert(teams).values({
      code:"r004-gps-"+suffix,name:"Synthetic other GPS team",agency:"Test only",organizationId:orgA.id,
    }).$returningId();
    expect((await centralRequest(b,"teams.recordLocation",{
      ...authorized,mutation:true,input:{...gps,teamId:otherGpsTeam.id},
    })).status).toBe(403);
    expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(0);
    // Fresher coordinates win even when two physical HTTP processes write
    // concurrently. Both legitimate history points may remain for audit.
    const olderFix={...gps,latitude:-27.11,capturedAt:new Date(gpsNow-5_000+321)};
    const newerFix={...gps,latitude:-27.22,capturedAt:new Date(gpsNow-5_000+322)};
    const updates=await Promise.all([
      centralRequest(a,"teams.recordLocation",{...authorized,mutation:true,input:newerFix}),
      centralRequest(b,"teams.recordLocation",{...authorized,mutation:true,input:olderFix}),
    ]);
    expect(updates.map(result=>result.status)).toEqual([200,200]);
    const [lastTeam]=await db.select().from(teams).where(eq(teams.id,team.id));
    expect(lastTeam.lastLocationAt).toEqual(newerFix.capturedAt);
    expect(Number(lastTeam.lastLatitude)).toBe(newerFix.latitude);
    expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(2);
    // Lost HTTP response followed by concurrent reconnect requests from the
    // two Central processes: one fix and one audit, not one per request.
    const reconnectFix={...gps,latitude:-27.33,capturedAt:new Date(gpsNow-1000+321),captureId:randomUUID()};
    const replayResults=await Promise.all(Array.from({length:8},(_,n)=>
      centralRequest(n%2===0?a:b,"teams.recordLocation",{...authorized,mutation:true,input:reconnectFix})));
    expect(replayResults.map(x=>x.status)).toEqual(Array(8).fill(200));
    expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(3);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received")))).toHaveLength(3);
    const [firstGpsAudit]=await db.select().from(auditLogs).where(and(
      eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received"),
    )).orderBy(auditLogs.id);
    expect(firstGpsAudit.afterData).toMatchObject({incidentId:occurrence.id});
    expect(firstGpsAudit.afterData).toHaveProperty("assignmentId");
    // Reusing the ID with different coordinates/time must conflict; foreign tenant/team cannot use it.
    expect((await centralRequest(b,"teams.recordLocation",{...authorized,mutation:true,input:{...reconnectFix,latitude:-27.34}})).status).toBe(409);
    expect((await centralRequest(a,"teams.recordLocation",{...authorized,mutation:true,input:{...reconnectFix,capturedAt:new Date(gpsNow-1000+322)}})).status).toBe(409);
    expect((await centralRequest(b,"teams.recordLocation",{...authorized,mutation:true,input:{...reconnectFix,teamId:otherGpsTeam.id}})).status).toBe(403);
    expect((await centralRequest(a,"teams.recordLocation",{...authorized,mutation:true,input:{...reconnectFix,captureId:"malformed"}})).status).toBe(400);
    // distinct verified captures in the same second may even have identical measurements.
    expect((await centralRequest(a,"teams.recordLocation",{...authorized,mutation:true,input:{...reconnectFix,captureId:randomUUID()}})).status).toBe(200);
    expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(4);
    const [recoveredGps]=await db.select().from(teams).where(eq(teams.id,team.id));
    expect(recoveredGps.lastLocationAt).toEqual(reconnectFix.capturedAt);
    const persisted=await db.select().from(teamLocations).where(and(
      eq(teamLocations.teamId,team.id),eq(teamLocations.captureId,reconnectFix.captureId)));
    expect(persisted).toHaveLength(1);
    expect(persisted[0].capturedAt).toEqual(reconnectFix.capturedAt);
    expect(Number(recoveredGps.lastLatitude)).toBe(reconnectFix.latitude);

    // #266: real service, two HTTP processes, one durable stream per authenticated scope.
    const sequenced={...gps,captureId:randomUUID(),deviceId:"synthetic_gps_device_01",sequence:3,
      capturedAt:new Date(gpsNow+321)};
    const writeSequence=(node:Probe,input:typeof sequenced|typeof gps)=>centralRequest(node,"teams.recordLocation",{...authorized,mutation:true,input});
    const results=await Promise.all(Array.from({length:8},(_,i)=>writeSequence(i%2===0?a:b!,sequenced)));
    expect(results.map(result=>result.status)).toEqual(Array(8).fill(200));
    const next={...sequenced,captureId:randomUUID(),sequence:5,latitude:-27.44,longitude:-48.44,
      capturedAt:new Date(gpsNow+322)};

    // #266: fail the final audit INSERT in the actual HTTP transaction,
    // after history, durable receipt and map position have been written.
    // The dedicated, empty loopback MySQL 8.4 schema is enforced in beforeAll.
    const readGpsState=async()=>{
      const [position]=await db.select({
        lastLatitude:teams.lastLatitude,lastLongitude:teams.lastLongitude,lastLocationAt:teams.lastLocationAt,
      }).from(teams).where(eq(teams.id,team.id));
      const history=await db.select().from(teamLocations)
        .where(eq(teamLocations.teamId,team.id)).orderBy(teamLocations.id);
      const receipts=await db.select().from(teamLocationSequenceReceipts)
        .where(eq(teamLocationSequenceReceipts.teamId,team.id)).orderBy(teamLocationSequenceReceipts.sequence);
      const audits=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
        eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received"))).orderBy(auditLogs.id);
      return {position,history,receipts,audits};
    };
    const beforeRollback=await readGpsState();
    expect(beforeRollback.history).toHaveLength(5);
    expect(beforeRollback.receipts.map(row=>row.sequence)).toEqual([3]);
    expect(beforeRollback.audits).toHaveLength(5);
    expect(beforeRollback.position.lastLocationAt).toEqual(sequenced.capturedAt);
    expect(Number(beforeRollback.position.lastLatitude)).toBe(sequenced.latitude);
    expect(Number(beforeRollback.position.lastLongitude)).toBe(sequenced.longitude);
    expect(Number.isSafeInteger(team.id)&&team.id>0).toBe(true);
    // Seed a fresh quota window to verify that even a failed audit INSERT
    // does not roll back the already-authorized HTTP admission charge.
    await db.insert(gpsActorRequestQuotas).values({
      actorUserId:agent.id,windowStartedAt:new Date(),requestCount:10,
    }).onDuplicateKeyUpdate({set:{windowStartedAt:new Date(),requestCount:10}});
    // Scope the temporary CHECK to this fixture and its exact ISO timestamp,
    // leaving prior audit rows and every other team unaffected.
    await connection!.query(
      `ALTER TABLE audit_logs ADD CONSTRAINT r004_gps_sequence_rollback CHECK (resource_type <> 'team' OR action <> 'location_received' OR resource_id <> ${team.id} OR JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.capturedAt')) <> '${next.capturedAt.toISOString()}')`
    );
    try {
      expect((await writeSequence(a,next)).status).toBe(500);
      // Read from the independent fixture connection, not the failing pool.
      expect(await readGpsState()).toEqual(beforeRollback);
      const [chargedAfterRollback]=await db.select().from(gpsActorRequestQuotas)
        .where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
      expect(chargedAfterRollback.requestCount).toBe(11);
    } finally {
      await connection!.query("ALTER TABLE audit_logs DROP CHECK r004_gps_sequence_rollback");
    }
    // Retry the exact same UUID, sequence, payload and millisecond timestamp
    // on another Central process. Then verify idempotent ACK on the first.
    const retry=await writeSequence(b,next);
    expect(retry.status).toBe(200);
    expect(retry.data).toMatchObject({success:true,captureId:next.captureId});
    const committed=await readGpsState();
    const hash=gpsCapturePayloadHash(next);
    expect(committed.history).toHaveLength(6);
    expect(committed.history.filter(row=>row.captureId===next.captureId)).toEqual([
      expect.objectContaining({capturePayloadHash:hash,capturedAt:next.capturedAt,captureScopeOrgId:orgA.id}),
    ]);
    expect(committed.receipts.map(row=>row.sequence)).toEqual([3,5]);
    expect(committed.receipts[1]).toMatchObject({captureId:next.captureId,payloadHash:hash,
      sessionHash:beforeRollback.receipts[0].sessionHash,organizationId:orgA.id,teamId:team.id,
      deviceHash:beforeRollback.receipts[0].deviceHash});
    expect(committed.position.lastLocationAt).toEqual(next.capturedAt);
    expect(Number(committed.position.lastLatitude)).toBe(next.latitude);
    expect(Number(committed.position.lastLongitude)).toBe(next.longitude);
    expect(committed.audits).toHaveLength(6);
    expect(committed.audits[5].afterData).toMatchObject({locationStored:true,capturedAt:next.capturedAt.toISOString(),incidentId:expect.any(Number),assignmentId:expect.any(Number)});
    const replay=await writeSequence(a,next);
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({success:true,captureId:next.captureId});
    expect(await readGpsState()).toEqual(committed);
    console.log("AXD_GPS_SEQUENCE_ROLLBACK_PASS");
    expect((await writeSequence(a,sequenced)).status).toBe(200);
    expect((await writeSequence(a,{...sequenced,latitude:-27.42})).status).toBe(409);
    expect((await writeSequence(b,{...next,captureId:randomUUID(),sequence:4})).status).toBe(409);
    expect((await writeSequence(a,{...next,captureId:randomUUID(),sequence:5})).status).toBe(409);
    expect((await writeSequence(a,{...next,captureId:randomUUID(),sequence:6,deviceId:"synthetic_gps_device_02"})).status).toBe(409);
    expect((await writeSequence(b,gps)).status).toBe(409);
    expect((await centralRequest(b,"teams.recordLocation",{...foreign,mutation:true,input:next})).status).toBe(403);
    expect((await writeSequence(a,{...next,teamId:otherGpsTeam.id})).status).toBe(403);
    const receipts=await db.select().from(teamLocationSequenceReceipts)
      .where(eq(teamLocationSequenceReceipts.teamId,team.id));
    expect(receipts.map(row=>row.sequence).sort((x,y)=>x-y)).toEqual([3,5]);
    expect(receipts.every(row=>row.deviceHash!==sequenced.deviceId&&row.organizationId===orgA.id)).toBe(true);
    expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(6);
    const [sequenceTeam]=await db.select().from(teams).where(eq(teams.id,team.id));
    expect(sequenceTeam.lastLocationAt).toEqual(next.capturedAt);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received")))).toHaveLength(6);
    console.log("AXD_GPS_SEQUENCE_PERSISTENT_PASS");

    // Seed only storage quota consumption in the isolated schema, on another
    // team for the same actor. The real HTTP paths must enforce the shared
    // quota across two processes without breaking authorized idempotent ACKs.
    const quotaBefore=await readGpsState();
    const quotaSeed=Array.from({length:GPS_MAX_WRITES_PER_WINDOW},()=>({
      teamId:otherGpsTeam.id,userId:agent.id,latitude:"-27.0000000",longitude:"-48.0000000",
      capturedAt:new Date(gpsNow+123),
    }));
    await db.insert(teamLocations).values(quotaSeed);
    const limited={...next,captureId:randomUUID(),sequence:6,capturedAt:new Date(gpsNow+323)};
    try {
      const denied=await Promise.all([writeSequence(a,limited),writeSequence(b,limited)]);
      expect(denied.map(x=>x.status)).toEqual([429,429]);
      expect((await writeSequence(b,next)).status).toBe(200);
      expect(await readGpsState()).toEqual(quotaBefore);
      // Shift only the synthetic seed out of the rolling window. An actual
      // HTTP retry can now write once; replay on the other instance is free.
      await db.update(teamLocations).set({
        receivedAt:new Date(Date.now()-(GPS_WRITE_WINDOW_SECONDS+10)*1000),
      }).where(and(eq(teamLocations.teamId,otherGpsTeam.id),eq(teamLocations.userId,agent.id)));
      expect((await writeSequence(a,limited)).status).toBe(200);
      expect((await writeSequence(b,limited)).status).toBe(200);
      const quotaAfter=await readGpsState();
      expect(quotaAfter.history).toHaveLength(7);
      expect(quotaAfter.audits).toHaveLength(7);
      expect(quotaAfter.receipts.map(row=>row.sequence)).toEqual([3,5,6]);
      expect(quotaAfter.position.lastLocationAt).toEqual(limited.capturedAt);
    } finally {
      await db.delete(teamLocations).where(and(eq(teamLocations.teamId,otherGpsTeam.id),eq(teamLocations.userId,agent.id)));
    }
    console.log("AXD_GPS_ACTOR_WRITE_QUOTA_PASS");

    // The separate HTTP admission budget counts even exact replays. Seed
    // only the remaining capacity; real competing HTTP nodes must allocate
    // the final slot once, without any history, receipt, map or audit effect.
    const beforeRequestQuota=await readGpsState();
    await db.insert(gpsActorRequestQuotas).values({
      actorUserId:agent.id,windowStartedAt:new Date(),requestCount:GPS_MAX_REQUESTS_PER_WINDOW-1,
    }).onDuplicateKeyUpdate({set:{windowStartedAt:new Date(),requestCount:GPS_MAX_REQUESTS_PER_WINDOW-1}});
    const lastSlot=await Promise.all([writeSequence(a,limited),writeSequence(b,limited)]);
    expect(lastSlot.map(x=>x.status).sort((x,y)=>x-y)).toEqual([200,429]);
    const [saturated]=await db.select().from(gpsActorRequestQuotas)
      .where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect(saturated.requestCount).toBe(GPS_MAX_REQUESTS_PER_WINDOW);
    expect((await writeSequence(b,{...limited,captureId:randomUUID(),sequence:7})).status).toBe(429);
    // A fresh valid cookie cannot bypass the actor quota, and other
    // operations such as tenant selection must remain available.
    const quotaLogin=await centralRequest(a,"auth.login",{mutation:true,input:{username,password}});
    expect(quotaLogin.status).toBe(200);
    const quotaCookie=quotaLogin.setCookie?.split(";")[0];
    if(!quotaCookie)throw Error("GPS quota test cookie missing");
    try{
      expect((await centralRequest(b,"teams.recordLocation",{
        cookie:quotaCookie,tenant:String(orgA.id),mutation:true,input:limited,
      })).status).toBe(429);
      expect((await centralRequest(a,"tenant.selection",{cookie:quotaCookie,tenant:String(orgA.id)})).status).toBe(200);
    }finally{
      expect((await centralRequest(a,"auth.logout",{cookie:quotaCookie,mutation:true})).status).toBe(200);
    }
    expect(await readGpsState()).toEqual(beforeRequestQuota);
    await db.update(gpsActorRequestQuotas).set({
      windowStartedAt:new Date(Date.now()-(GPS_REQUEST_WINDOW_SECONDS+10)*1000),
    }).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect((await writeSequence(a,limited)).status).toBe(200);
    expect((await writeSequence(b,limited)).status).toBe(200);
    const [renewed]=await db.select().from(gpsActorRequestQuotas)
      .where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect(renewed.requestCount).toBe(2);
    expect(await readGpsState()).toEqual(beforeRequestQuota);
    // A schema-valid request with a conflicting sequence is still admitted.
    // It must consume the final slot even though no GPS state is published.
    await db.update(gpsActorRequestQuotas).set({
      windowStartedAt:new Date(),requestCount:GPS_MAX_REQUESTS_PER_WINDOW-1,
    }).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect((await writeSequence(a,{...limited,captureId:randomUUID()})).status).toBe(409);
    const [chargedConflict]=await db.select().from(gpsActorRequestQuotas)
      .where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect(chargedConflict.requestCount).toBe(GPS_MAX_REQUESTS_PER_WINDOW);
    expect((await writeSequence(b,limited)).status).toBe(429);
    expect(await readGpsState()).toEqual(beforeRequestQuota);
    // Restore the laboratory fixture's budget for later tests.
    await db.update(gpsActorRequestQuotas).set({
      windowStartedAt:new Date(),requestCount:2,
    }).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    console.log("AXD_GPS_REQUEST_QUOTA_ROLLBACK_PASS");
    console.log("AXD_GPS_ACTOR_REQUEST_QUOTA_PASS");

    // New bounded load scenario: 32 concurrent authenticated requests across
    // two real Central processes, half exact replay and half sequence conflicts.
    // Measure the candidate only; no institutional performance SLA implied.
    const loadBefore=await readGpsState();
    await db.update(gpsActorRequestQuotas).set({
      windowStartedAt:new Date(),requestCount:2,
    }).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    const startLoad=performance.now();
    const samples=await Promise.all(Array.from({length:32},async(_,i)=>{
      const started=performance.now();
      const replay=i%4<2; // both nodes receive both request types
      const result=await writeSequence(i%2===0?a:b!,replay?limited:{...limited,captureId:randomUUID()});
      return {status:result.status,expected:replay?200:409,elapsed:performance.now()-started};
    }));
    const totalMs=performance.now()-startLoad;
    expect(samples.map(sample=>sample.status)).toEqual(samples.map(sample=>sample.expected));
    const [loadQuota]=await db.select().from(gpsActorRequestQuotas)
      .where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
    expect(loadQuota.requestCount).toBe(34);
    expect(await readGpsState()).toEqual(loadBefore);
    const latencies=samples.map(sample=>sample.elapsed).sort((a,b)=>a-b);
    const percentile=(q:number)=>Math.round(latencies[Math.ceil(q*latencies.length)-1]);
    console.log("AXD_GPS_BOUNDED_LOAD_METRICS",JSON.stringify({
      requests:32,nodes:2,ack:16,conflict:16,totalMs:Math.round(totalMs),
      p50Ms:percentile(.5),p95Ms:percentile(.95),maxMs:percentile(1),
    }));
    console.log("AXD_GPS_BOUNDED_LOAD_PASS");
    await db.update(gpsActorRequestQuotas).set({
      windowStartedAt:new Date(),requestCount:2,
    }).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));

    // Grant users.view to a distinct synthetic administrator; never grant it
    // to the PWA agent. Test both listing endpoints with real MySQL data.
    const adminName = "r004-admin-" + suffix;
    const adminPassword = "R004-admin-only-" + randomBytes(18).toString("hex");
    const adminHash = await hashLocalPassword(adminPassword);
    const [admin] = await db.insert(users).values({
      openId: adminName, username: adminName, passwordHash: adminHash,
      operationalRole: "administrador", role: "admin",
    }).$returningId();
    const [adminRole] = await db.insert(accessRoles).values({
      code: "r004-admin-role-" + suffix, name: "Synthetic administrator", defaultScope: "global",
    }).$returningId();
    const [existingUsersView] = await db.select({ id: accessPermissions.id }).from(accessPermissions)
      .where(eq(accessPermissions.code, "users.view")).limit(1);
    const usersView = existingUsersView ?? (await db.insert(accessPermissions).values({
      code: "users.view", resource: "users", action: "view",
    }).$returningId())[0];
    await db.insert(rolePermissions).values({ roleId: adminRole.id, permissionId: usersView.id });
    const [existingDispatchCreate]=await db.select({id:accessPermissions.id}).from(accessPermissions)
      .where(eq(accessPermissions.code,"dispatch.create")).limit(1);
    const dispatchCreate=existingDispatchCreate??(await db.insert(accessPermissions).values({
      code:"dispatch.create",resource:"dispatch",action:"create",
    }).$returningId())[0];
    await db.insert(rolePermissions).values({roleId:adminRole.id,permissionId:dispatchCreate.id});
    if (process.env.AXE_V8_BROWSER_MODULE) {
      for (const code of ["roles.view", "roles.assign", "teams.view"]) {
        const [existing] = await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
        const permission=existing??(await db.insert(accessPermissions).values({code,resource:code.split(".")[0],action:code.split(".")[1]}).$returningId())[0];
        await db.insert(rolePermissions).values({roleId:adminRole.id,permissionId:permission.id});
      }
    }
    await assignUserRole({ userId: admin.id, roleId: adminRole.id, actorUserId: admin.id });
    const adminLogin = await centralRequest(a, "auth.login", {
      mutation: true, input: { username: adminName, password: adminPassword },
    });
    expect(adminLogin.status).toBe(200);
    const adminCookie = adminLogin.setCookie?.split(";")[0];
    if (!adminCookie || !adminCookie.startsWith(COOKIE_NAME + "=")) throw new Error("Test admin cookie missing");

    // Two independent HTTP workers compete for ONE occurrence with two
    // different eligible teams. A losing or replayed request must never
    // create a second assignment, event or audit row.
    const [raceA]=await db.insert(teams).values({
      code:"r004-ra-"+suffix,name:"Synthetic race A",agency:"Test only",organizationId:orgA.id,
    }).$returningId();
    const [raceB]=await db.insert(teams).values({
      code:"r004-rb-"+suffix,name:"Synthetic race B",agency:"Test only",organizationId:orgA.id,
    }).$returningId();
    const [foreignTeam]=await db.insert(teams).values({
      code:"r004-rf-"+suffix,name:"Synthetic foreign race team",agency:"Test only",organizationId:orgB.id,
    }).$returningId();
    const createRaceIncident=()=>createIncidentForTenant(orgA.id,{
      actorUserId:agent.id,session:dispatchSession,category:"Synthetic dispatch race",priority:"media",origin:"central",
      description:"Synthetic dispatch rollback fixture",address:"Synthetic address",latitude:-27,longitude:-48,
    });
    const makeVehicle=async(label:string,teamId:number,organizationId:number)=>{
      const [vehicle]=await db.insert(vehicles).values({
        prefix:"r004-"+label+"-"+suffix,licensePlate:label+suffix.slice(0,12),type:"Synthetic CI",teamId,
      }).$returningId();
      await db.insert(vehicleTenantScopes).values({vehicleId:vehicle.id,organizationId});
      return vehicle.id;
    };
    const vehicleA=await makeVehicle("a",raceA.id,orgA.id);
    const vehicleB=await makeVehicle("b",raceB.id,orgA.id);
    const foreignVehicle=await makeVehicle("f",foreignTeam.id,orgB.id);
    const race=await createRaceIncident();
    const sendAssign=(node:Probe,incidentId:number,teamId:number,expectedStatusRevision:number,vehicleId?:number)=>centralRequest(node,"incidents.assign",{
      cookie:adminCookie,tenant:String(orgA.id),mutation:true,input:{incidentId,teamId,expectedStatusRevision,vehicleId},
    });
    expect((await sendAssign(a,race.id,foreignTeam.id,race.statusRevision)).status).toBe(403);
    // Also test the real write boundary independently of earlier router checks.
    await expect(assignTeamToIncident({
      incidentId:race.id,teamId:foreignTeam.id,actorUserId:agent.id,session:dispatchSession,
      expectedTenantId:orgA.id,expectedStatusRevision:race.statusRevision,
    })).rejects.toMatchObject({code:"FORBIDDEN"});
    expect((await sendAssign(a,race.id,raceA.id,race.statusRevision,foreignVehicle)).status).toBe(403);
    await expect(assignTeamToIncident({
      incidentId:race.id,teamId:raceA.id,vehicleId:foreignVehicle,actorUserId:agent.id,session:dispatchSession,
      expectedTenantId:orgA.id,expectedStatusRevision:race.statusRevision,
    })).rejects.toMatchObject({code:"FORBIDDEN"});
    const raceResults=await Promise.all([
      sendAssign(a,race.id,raceA.id,race.statusRevision,vehicleA),
      sendAssign(b,race.id,raceB.id,race.statusRevision,vehicleB),
    ]);
    expect(raceResults.map(result=>result.status).sort((x,y)=>x-y)).toEqual([200,409]);
    const [winner]=await db.select().from(incidents).where(eq(incidents.id,race.id));
    expect(winner).toMatchObject({status:"despachada",statusRevision:race.statusRevision+1});
    const winningTeam=winner.assignedTeamId;
    expect([raceA.id,raceB.id]).toContain(winningTeam);
    const winningVehicle=winningTeam===raceA.id?vehicleA:vehicleB;
    expect(winner.assignedVehicleId).toBe(winningVehicle);
    const loser=winningTeam===raceA.id?raceB.id:raceA.id;
    expect((await sendAssign(b,race.id,loser,race.statusRevision)).status).toBe(409);
    expect(await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,race.id)))
      .toEqual([expect.objectContaining({teamId:winningTeam,vehicleId:winningVehicle,status:"pendente"})]);
    expect(await db.select().from(incidentEvents).where(and(
      eq(incidentEvents.incidentId,race.id),eq(incidentEvents.eventType,"team_dispatched"),
    ))).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,race.id),eq(auditLogs.action,"team_assigned"),
    ))).toHaveLength(1);
    const [losingTeam]=await db.select().from(teams).where(eq(teams.id,loser));
    expect(losingTeam.status).toBe("disponivel");

    // Inject a failure into the incident audit INSERT, AFTER assignment/team/
    // incident and event writes. The entire transaction must roll back.
    const rollback=await createRaceIncident();
    expect(Number.isSafeInteger(rollback.id)).toBe(true);
    await connection!.query(
      `ALTER TABLE audit_logs ADD CONSTRAINT r004_dispatch_rollback CHECK (resource_type <> 'incident' OR action <> 'team_assigned' OR resource_id <> ${rollback.id})`
    );
    try {
      expect((await sendAssign(a,rollback.id,loser,rollback.statusRevision)).status).toBe(500);
      const [unchanged]=await db.select().from(incidents).where(eq(incidents.id,rollback.id));
      expect(unchanged).toMatchObject({status:rollback.status,statusRevision:rollback.statusRevision,assignedTeamId:null});
      expect(await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,rollback.id))).toHaveLength(0);
      expect(await db.select().from(incidentEvents).where(and(
        eq(incidentEvents.incidentId,rollback.id),eq(incidentEvents.eventType,"team_dispatched"),
      ))).toHaveLength(0);
      expect(await db.select().from(auditLogs).where(and(
        eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,rollback.id),eq(auditLogs.action,"team_assigned"),
      ))).toHaveLength(0);
      const [untouchedTeam]=await db.select().from(teams).where(eq(teams.id,loser));
      expect(untouchedTeam.status).toBe("disponivel");
    } finally {
      await connection!.query("ALTER TABLE audit_logs DROP CHECK r004_dispatch_rollback");
    }
    // An explicitly retried revision is legal only after the earlier rollback.
    expect((await sendAssign(b,rollback.id,loser,rollback.statusRevision)).status).toBe(200);
    expect((await sendAssign(a,rollback.id,loser,rollback.statusRevision)).status).toBe(409);
    expect(await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,rollback.id))).toHaveLength(1);

    // Concurrent distribution to two distinct fresh teams/vehicles must
    // preserve both assignments, rather than conflate the queue entries.
    const [route1]=await db.insert(teams).values({
      code:"r004-d1-"+suffix,name:"Synthetic distribution 1",agency:"Test only",organizationId:orgA.id,
    }).$returningId();
    const [route2]=await db.insert(teams).values({
      code:"r004-d2-"+suffix,name:"Synthetic distribution 2",agency:"Test only",organizationId:orgA.id,
    }).$returningId();
    const v1=await makeVehicle("d1",route1.id,orgA.id);
    const v2=await makeVehicle("d2",route2.id,orgA.id);
    const i1=await createRaceIncident(),i2=await createRaceIncident();
    const distributed=await Promise.all([
      sendAssign(a,i1.id,route1.id,i1.statusRevision,v1),
      sendAssign(b,i2.id,route2.id,i2.statusRevision,v2),
    ]);
    expect(distributed.map(r=>r.status)).toEqual([200,200]);
    for(const [incident,teamId,vehicleId] of [[i1,route1.id,v1],[i2,route2.id,v2]] as const){
      const [row]=await db.select().from(incidents).where(eq(incidents.id,incident.id));
      expect(row).toMatchObject({assignedTeamId:teamId,assignedVehicleId:vehicleId,status:"despachada",statusRevision:incident.statusRevision+1});
      expect(await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,incident.id)))
        .toEqual([expect.objectContaining({teamId,vehicleId,status:"pendente"})]);
      expect(await db.select().from(auditLogs).where(and(
        eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,incident.id),eq(auditLogs.action,"team_assigned"),
      ))).toHaveLength(1);
    }

    // An administrative status change wins the vehicle row lock before
    // a concurrent dispatch reaches the actual write boundary.
    const maintenanceIncident=await createRaceIncident();
    const vehicleLock=await createConnection(settings());
    try {
      await vehicleLock.beginTransaction();
      await vehicleLock.execute("UPDATE vehicles SET vehicle_status='manutencao' WHERE id=?",[v2]);
      const pending=sendAssign(b,maintenanceIncident.id,route2.id,maintenanceIncident.statusRevision,v2);
      const outcome=pending.then(r=>r.status,()=>0);
      await new Promise(resolve=>setTimeout(resolve,100));
      await vehicleLock.commit();
      expect(await outcome).toBe(409);
    } finally {
      await vehicleLock.rollback().catch(()=>{});
      await vehicleLock.end();
    }
    const [notAssigned]=await db.select().from(incidents).where(eq(incidents.id,maintenanceIncident.id));
    expect(notAssigned).toMatchObject({assignedTeamId:null,assignedVehicleId:null,statusRevision:maintenanceIncident.statusRevision});
    expect(await db.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId,maintenanceIncident.id))).toHaveLength(0);

    const allUsers = await centralRequest(b, "administration.users", { cookie: adminCookie });
    expect(allUsers.status).toBe(200);
    const pagedUsers = await centralRequest(b, "access.users", {
      cookie: adminCookie, input: { page: 1, pageSize: 100, search: username },
    });
    expect(pagedUsers.status).toBe(200);
    const lists = [
      allUsers.data as Array<{ user: Record<string, unknown> }>,
      (pagedUsers.data as { rows: Array<{ user: Record<string, unknown> }> }).rows,
    ];
    for (const rows of lists) {
      expect(rows.some(row => row.user.id === agent.id)).toBe(true);
      for (const { user } of rows) {
        expect(Object.keys(user).sort()).toEqual(Object.keys(currentUser.data as object).sort());
        for (const key of ["passwordHash", "failedLoginAttempts", "lockedUntil"])
          expect(Object.hasOwn(user, key)).toBe(false);
      }
      expect(JSON.stringify(rows).includes(passwordHash)).toBe(false);
      expect(JSON.stringify(rows).includes(adminHash)).toBe(false);
    }
    if (process.env.AXE_V8_BROWSER_MODULE) {
      // Real compiled Central, real browser login and DB reads. Intercept the
      // single synthetic conflict response at the UI boundary; server-side
      // concurrency remains covered separately by the R004 real HTTP tests.
      const {chromium}=await import(process.env.AXE_V8_BROWSER_MODULE);
      const browser=await chromium.launch({headless:true});
      try {
        const origin="http://127.0.0.1:"+a.port;
        const context=await browser.newContext({serviceWorkers:"block"});
        try {
          await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
          const page=await context.newPage();page.setDefaultTimeout(15000);
          await page.goto(origin+"/login");
          await page.locator('input[autocomplete="username"]').fill(adminName);
          await page.locator('input[autocomplete="current-password"]').fill(adminPassword);
          await Promise.all([page.waitForURL(origin+"/"),page.getByRole("button",{name:"Entrar",exact:true}).click()]);
          const httpStatuses:string[]=[];
          page.on("response",(response:any)=>{const u=new URL(response.url());if(u.origin===origin&&u.pathname.startsWith("/api/trpc/"))httpStatuses.push(u.pathname+":"+response.status());});
          try {
            await page.goto(origin+"/administracao/usuarios");
            const heading=page.getByRole("heading",{name:"Usuários e acessos"});
            const choose=page.getByRole("heading",{name:"Selecione a empresa ativa"});
            await heading.or(choose).first().waitFor();
            if(await choose.isVisible()) {
              await page.getByRole("button",{name:/Synthetic PWA tenant A/}).click();
              await heading.waitFor();
            }
            expect(await page.evaluate(()=>localStorage.getItem("dispatch.activeOrganizationId"))).toBe(String(orgA.id));
          } catch(error) {
            console.error("V8.1 admin navigation diagnostics", JSON.stringify({path:new URL(page.url()).pathname,tenantSelection:await page.getByRole("heading",{name:"Selecione a empresa ativa"}).isVisible().catch(()=>false),noTenant:await page.getByRole("heading",{name:"Nenhuma empresa autorizada"}).isVisible().catch(()=>false),httpStatuses:httpStatuses.slice(-30)}));
            throw error;
          }
          // The search includes openId, but userDisplay does not render openId or username.
          // Give only this synthetic browser fixture an explicit visible name.
          const visibleName = "Synthetic PWA agent " + suffix;
          await db.update(users).set({name:visibleName}).where(eq(users.id,agent.id));
          const scoped = await centralRequest(a,"access.users",{cookie:adminCookie,tenant:String(orgA.id),input:{page:1,pageSize:20,search:visibleName}});
          expect(scoped.status).toBe(200);
          const scopedRows=(scoped.data as {rows:Array<{user:{id:number;name:string}}>} ).rows;
          expect(scopedRows.filter(row=>row.user.id===agent.id && row.user.name===visibleName)).toHaveLength(1);
          const row=page.getByRole("row").filter({has:page.getByText(visibleName,{exact:true})});
          try {
            await page.getByPlaceholder("Pesquisar por nome, e-mail ou identificador").fill(visibleName);
            await row.waitFor({state:"visible"});
            expect(await row.count()).toBe(1);
            await row.getByRole("button",{name:"Alterar perfil",exact:true}).click();
          } catch(error) {
            console.error("V8.2 row diagnostics",JSON.stringify({path:new URL(page.url()).pathname,apiTargetCount:scopedRows.filter(row=>row.user.id===agent.id).length,visibleMatches:await row.count(),httpStatuses:httpStatuses.slice(-30)}));
            throw error;
          }
          const dialog=page.getByRole("dialog");await dialog.waitFor();
          expect(await dialog.getByRole("combobox",{name:"Novo perfil",exact:true}).count()).toBe(1);
          expect(await dialog.getByRole("combobox",{name:"Organização",exact:true}).count()).toBe(1);
          const before=await assignments(agent.id);let attempts=0;
          await page.route("**/api/trpc/access.assignRole*",async(route:any)=>{
            attempts++;const url=new URL(route.request().url());
            const body=route.request().postDataJSON();
            const payload=url.searchParams.has("batch")?body?.["0"]?.json:body?.json;
            expect(payload?.userId).toBe(agent.id);
            const error={error:{json:{message:"Synthetic concurrent conflict",code:-32009,data:{code:"CONFLICT",httpStatus:409,path:"access.assignRole"}}}};
            await route.fulfill({status:409,contentType:"application/json",body:JSON.stringify(url.searchParams.has("batch")?[error]:error)});
          });
          const submit=dialog.getByRole("button",{name:"Substituir perfil",exact:true});
          await submit.click();
          await dialog.getByText("Operação concorrente.",{exact:false}).waitFor();
          expect(await submit.isDisabled()).toBe(true);
          await new Promise(resolve=>setTimeout(resolve,1200));expect(attempts).toBe(1);
          await dialog.getByRole("button",{name:"Atualizar e fechar",exact:true}).click();
          await dialog.waitFor({state:"hidden"});expect(await assignments(agent.id)).toEqual(before);
          console.log("V8 browser: real login + admin data + synthetic 409 + no retry + unchanged MySQL");
        } finally { await context.close(); }
      } finally { await browser.close(); }
    }
    // P0: independent authenticated agents on the SAME team compete under the incident row lock.
    const otherUsername = "r004-owner-" + suffix;
    const [otherAgent] = await db.insert(users).values({
      openId: otherUsername, username: otherUsername, passwordHash, operationalRole: "agente", teamId: team.id,
    }).$returningId();
    await assignUserRole({ ...scope, userId: otherAgent.id, actorUserId: otherAgent.id, roleId: role.id });
    const otherLogin = await centralRequest(b, "auth.login", { mutation: true, input: { username: otherUsername, password } });
    expect(otherLogin.status).toBe(200);
    const otherCookie = otherLogin.setCookie?.split(";")[0];
    if (!otherCookie || !otherCookie.startsWith(COOKIE_NAME + "=")) throw new Error("Synthetic second agent cookie missing");
    const otherAuthorized = { cookie: otherCookie, tenant: String(orgA.id) };
    const ownershipIncident = await createIncidentForTenant(orgA.id, {
      actorUserId: agent.id, session: dispatchSession, category: "Synthetic individual ownership",
      priority: "media", origin: "central", description: "Synthetic ownership race", address: "Synthetic address", latitude: -27, longitude: -48,
    });
    const ownershipSent = await assignTeamToIncident({incidentId:ownershipIncident.id, teamId:team.id, actorUserId:agent.id, session:dispatchSession});
    const competingOwners = await Promise.all([
      centralRequest(a,"incidents.respondToAssignment",{...authorized,mutation:true,input:{incidentId:ownershipIncident.id,accepted:true,expectedStatusRevision:ownershipSent.statusRevision}}),
      centralRequest(b,"incidents.respondToAssignment",{...otherAuthorized,mutation:true,input:{incidentId:ownershipIncident.id,accepted:true,expectedStatusRevision:ownershipSent.statusRevision}}),
    ]);
    expect(competingOwners.map(result=>result.status).sort((x,y)=>x-y)).toEqual([200,409]);
    const firstWon = competingOwners[0].status === 200;
    const winnerId = firstWon ? agent.id : otherAgent.id;
    const [owned] = await db.select().from(incidents).where(eq(incidents.id,ownershipIncident.id));
    expect(owned).toMatchObject({responsibleAgentId:winnerId,status:"aceita",statusRevision:ownershipSent.statusRevision+1});
    const ownerMove = {incidentId:owned.id,expectedStatus:"aceita",nextStatus:"em_atendimento",expectedStatusRevision:owned.statusRevision,note:"Synthetic ownership transition"};
    expect((await centralRequest(b,"incidents.transition",{...(firstWon?otherAuthorized:authorized),mutation:true,input:ownerMove})).status).toBe(403);
    expect((await centralRequest(a,"incidents.transition",{...(firstWon?authorized:otherAuthorized),mutation:true,input:ownerMove})).status).toBe(200);
    const ownershipAudits = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,owned.id),eq(auditLogs.action,"assignment_accepted")));
    expect(ownershipAudits).toHaveLength(1);
    expect(ownershipAudits[0].afterData).toMatchObject({responsibleAgentId:winnerId});
    expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,owned.id),eq(incidentEvents.eventType,"status_changed")))).toHaveLength(1);
    console.log("AXD_INDIVIDUAL_OWNERSHIP_RACE_PASS");
    const winnerAuth=firstWon?authorized:otherAuthorized;
    const loserAuth=firstWon?otherAuthorized:authorized;
    const loserId=firstWon?otherAgent.id:agent.id;
    const supervisorAuth={cookie:adminCookie,tenant:String(orgA.id)};
    const ownershipChange=(node:Probe,auth:{cookie:string;tenant:string},action:string,revision:number,targetAgentId?:number)=>centralRequest(node,"incidents.changeOwnership",{...auth,mutation:true,input:{action,incidentId:owned.id,expectedStatusRevision:revision,reason:"Synthetic handover",...(targetAgentId!==undefined?{targetAgentId}:{})}});
    const currentRevision=owned.statusRevision+1;
    expect((await ownershipChange(a,loserAuth,"release",currentRevision)).status).toBe(403);
    expect((await ownershipChange(a,winnerAuth,"release",owned.statusRevision)).status).toBe(409);
    expect((await ownershipChange(a,winnerAuth,"release",currentRevision)).status).toBe(200);
    const [released]=await db.select().from(incidents).where(eq(incidents.id,owned.id));
    expect(released).toMatchObject({responsibleAgentId:null,ownershipClaimRequired:true,status:"em_atendimento",assignedTeamId:team.id,statusRevision:currentRevision+1});
    expect((await centralRequest(a,"incidents.transition",{...winnerAuth,mutation:true,input:{incidentId:owned.id,nextStatus:"pausada",expectedStatusRevision:released.statusRevision,note:"Synthetic stale owner"}})).status).toBe(409);
    expect((await ownershipChange(b,loserAuth,"claim",released.statusRevision)).status).toBe(200);
    expect((await ownershipChange(a,winnerAuth,"claim",released.statusRevision)).status).toBe(409);
    const [claimed]=await db.select().from(incidents).where(eq(incidents.id,owned.id));
    expect(claimed).toMatchObject({responsibleAgentId:loserId,ownershipClaimRequired:false,status:"em_atendimento",statusRevision:released.statusRevision+1});
    expect((await ownershipChange(a,loserAuth,"redistribute",claimed.statusRevision,winnerId)).status).toBe(403);
    expect((await ownershipChange(a,supervisorAuth,"redistribute",claimed.statusRevision,admin.id)).status).toBe(403);
    expect((await ownershipChange(a,supervisorAuth,"redistribute",claimed.statusRevision,winnerId)).status).toBe(200);
    const [redistributed]=await db.select().from(incidents).where(eq(incidents.id,owned.id));
    expect(redistributed).toMatchObject({responsibleAgentId:winnerId,ownershipClaimRequired:false,status:"em_atendimento",statusRevision:claimed.statusRevision+1});
    for(const action of ["ownership_released","ownership_claimed","ownership_redistributed"]){
      expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,owned.id),eq(auditLogs.action,action)))).toHaveLength(1);
    }
    console.log("AXD_INDIVIDUAL_OWNERSHIP_HANDOVER_PASS");

    // Keep the extra active F284 incident after all authorized GPS scenarios.
    // F284 laboratory backend: the same locked write, real receipt, lost ACK replay.
    const { transitionIncidentDurableLab } = await import("./dbLegacy");
    const durable = await createIncidentForTenant(orgA.id,{
      actorUserId:agent.id,session:dispatchSession,category:"Synthetic F284",priority:"media",origin:"central",
      description:"Synthetic F284 fixture",address:"Synthetic address",latitude:0,longitude:0,
    });
    const durableDispatch=await assignTeamToIncident({incidentId:durable.id,teamId:team.id,actorUserId:agent.id,session:dispatchSession});
    expect((await centralRequest(a,"incidents.respondToAssignment",{
      ...authorized,mutation:true,input:{incidentId:durable.id,accepted:true,expectedStatusRevision:durableDispatch.statusRevision},
    })).status).toBe(200);
    const [durableAccepted]=await db.select().from(incidents).where(eq(incidents.id,durable.id));
    // Bind this receipt to the authenticated browser session used by the
    // HTTP replay below, not to the distinct synthetic dispatch session.
    const browserSession = await verifyLocalSessionToken(cookie.slice(COOKIE_NAME.length + 1));
    if (!browserSession || browserSession.userId !== agent.id) throw new Error("PWA session identity missing");
    expect(browserSession.jti).not.toBe(dispatchSession.jti);
    const durableCommand={
      commandId:randomUUID(),incidentId:durable.id,actorUserId:agent.id,session:browserSession,
      expectedTenantId:orgA.id,expectedAssignedTeamId:team.id,expectedStatus:"aceita" as const,
      expectedStatusRevision:durableAccepted.statusRevision,nextStatus:"em_atendimento" as const,note:"Synthetic F284 start",
    };
    const durableApplied=await transitionIncidentDurableLab(durableCommand);
    expect(durableApplied).toMatchObject({kind:"applied",ack:{id:durable.id,status:"em_atendimento",statusRevision:durableAccepted.statusRevision+1,replayed:false}});
    // Later state must not replace the original ACK.
    expect((await centralRequest(b,"incidents.transition",{
      ...authorized,mutation:true,input:{incidentId:durable.id,expectedStatus:"em_atendimento",nextStatus:"pausada",expectedStatusRevision:durableAccepted.statusRevision+1,note:"Synthetic later pause"},
    })).status).toBe(200);
    expect(await transitionIncidentDurableLab(durableCommand)).toMatchObject({kind:"replay",ack:{id:durable.id,status:"em_atendimento",statusRevision:durableAccepted.statusRevision+1,replayed:true}});
    expect(await transitionIncidentDurableLab({...durableCommand,note:"Changed payload"})).toEqual({kind:"conflict"});
    // Even an active session of the same actor may not recover another session's receipt.
    expect(await transitionIncidentDurableLab({...durableCommand,session:dispatchSession})).toEqual({kind:"conflict"});
    expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,durable.id),eq(incidentEvents.eventType,"status_changed")))).toHaveLength(2);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,durable.id),eq(auditLogs.action,"status_transition")))).toHaveLength(2);
    console.log("AXD_F284_DURABLE_REPLAY_PASS");

    // F284 integrated authenticated endpoint (laboratory gate) through real HTTP.
    const httpCommandId = randomUUID();
    const [httpPaused] = await db.select().from(incidents).where(eq(incidents.id,durable.id));
    expect(httpPaused.status).toBe("pausada");
    // The actual PWA queue generates/persists the descriptor; use the real
    // server response rather than an in-memory server double.
    const queueStorageMap = new Map<string,string>();
    const queueStorage = {
      getItem: (key:string) => queueStorageMap.get(key) ?? null,
      setItem: (key:string,value:string) => { queueStorageMap.set(key,value); },
      removeItem: (key:string) => { queueStorageMap.delete(key); },
    };
    const queueScope = { actorUserId:agent.id, organizationId:orgA.id, teamId:team.id };
    const scoped = await centralRequest(a,"incidents.durableQueueScope",authorized);
    expect(scoped.status).toBe(200);
    expect(scoped.data).toMatchObject(queueScope);
    const sessionEpoch=(scoped.data as {sessionEpoch:string}).sessionEpoch;
    expect(sessionEpoch).toMatch(/^[a-f0-9]{64}$/);
    expect(sessionEpoch).not.toBe(browserSession.jti);
    expect(sessionEpoch).not.toBe(hashLocalSessionId(browserSession.jti));
    expect(await centralRequest(b,"incidents.durableQueueScope",authorized)).toMatchObject({status:200,data:scoped.data});
    expect((await centralRequest(b,"incidents.durableQueueScope",foreign)).status).toBe(403);
    expect((await centralRequest(b,"incidents.durableQueueScope")).status).toBe(401);
    const browserQueue = DurableTransitionQueue.open(queueStorage, queueScope);
    browserQueue.enqueue({commandId:httpCommandId,incidentId:durable.id,nextStatus:"em_atendimento",expectedStatus:"pausada",
      expectedStatusRevision:httpPaused.statusRevision,note:"Synthetic F284 endpoint start"});
    const descriptor = browserQueue.confirmSend(httpCommandId,true);
    expect(descriptor.expectedAssignedTeamId).toBe(team.id);
    const durableHttp=(node:Probe,commandId:string,overrides:Record<string,unknown>={})=>centralRequest(node,"incidents.transitionDurable",{
      ...authorized,mutation:true,input:{...descriptor,commandId,sessionEpoch,...overrides},
    });
    // Reconnected clients must present the original current session epoch,
    // even on a command UUID which has never reached the server.
    const mismatchedEpoch=sessionEpoch.replace(/^./,sessionEpoch[0]==="a"?"b":"a");
    expect((await durableHttp(a,randomUUID(),{sessionEpoch:mismatchedEpoch})).status).toBe(403);
    expect((await durableHttp(a,randomUUID(),{sessionEpoch:undefined})).status).toBe(400);
    // Real concurrent collision on the unique command_id across both instances.
    const [httpA,httpB]=await Promise.all([durableHttp(a,httpCommandId),durableHttp(b,httpCommandId)]);
    expect([httpA.status,httpB.status]).toEqual([200,200]);
    for(const response of [httpA,httpB]) {
      expect(response.data).toMatchObject({ack:{id:durable.id,status:"em_atendimento",statusRevision:httpPaused.statusRevision+1,assignedTeamId:team.id}});
    }
    expect([(httpA.data as {kind:string}).kind,(httpB.data as {kind:string}).kind].sort()).toEqual(["applied","replay"]);
    expect((httpA.data as {ack:{replayed:boolean}}).ack.replayed||(httpB.data as {ack:{replayed:boolean}}).ack.replayed).toBe(true);
    const [httpAfter]=await db.select().from(incidents).where(eq(incidents.id,durable.id));
    expect(httpAfter).toMatchObject({status:"em_atendimento",statusRevision:httpPaused.statusRevision+1});
    expect(await db.select().from(incidentTransitionCommandReceipts).where(eq(incidentTransitionCommandReceipts.commandId,httpCommandId))).toHaveLength(1);
    // Same UUID with a different descriptor is refused, never replayed.
    expect((await durableHttp(a,httpCommandId,{note:"Synthetic divergent payload"})).status).toBe(409);
    // Scope and syntax are enforced before any write.
    expect((await durableHttp(a,randomUUID(),{expectedAssignedTeamId:team.id+9999})).status).toBe(409);
    expect((await durableHttp(a,randomUUID(),{nextStatus:"cancelada"})).status).toBe(400);
    expect((await durableHttp(a,"not-a-uuid")).status).toBe(400);
    // Response loss: reopen the actual persisted queue, confirm manually,
    // and send the original UUID AFTER the revision has already committed.
    const restartedQueue = DurableTransitionQueue.open(queueStorage, queueScope);
    expect(restartedQueue.revalidate(queueScope)).toBe(true);
    expect(restartedQueue.get(httpCommandId)?.attempt).toBe("sent-unknown");
    const retryDescriptor = restartedQueue.confirmSend(httpCommandId,true);
    expect(retryDescriptor).toEqual(descriptor);
    const httpReplay = await durableHttp(b,httpCommandId,retryDescriptor);
    expect(httpReplay.status).toBe(200);
    expect(httpReplay.data).toMatchObject({kind:"replay",ack:{id:durable.id,status:"em_atendimento",
      statusRevision:httpPaused.statusRevision+1,assignedTeamId:team.id,replayed:true}});
    expect(restartedQueue.acknowledge(httpCommandId,(httpReplay.data as {ack:DurableAck}).ack)).toBe(true);
    expect(restartedQueue.items()).toHaveLength(0);
    // A NEW UUID with the same stale revision must still fail CAS.
    expect((await durableHttp(a,randomUUID())).status).toBe(409);
    // Earlier receipt remains replayable over HTTP even after two later transitions.
    const originalReplay=await durableHttp(a,durableCommand.commandId,{
      expectedStatus:durableCommand.expectedStatus,expectedStatusRevision:durableCommand.expectedStatusRevision,
      nextStatus:durableCommand.nextStatus,note:durableCommand.note,
    });
    expect(originalReplay.status).toBe(200);
    expect(originalReplay.data).toMatchObject({kind:"replay",ack:{id:durable.id,status:"em_atendimento",
      statusRevision:durableAccepted.statusRevision+1,replayed:true}});
    const [httpUnchanged]=await db.select().from(incidents).where(eq(incidents.id,durable.id));
    expect(httpUnchanged).toMatchObject({status:"em_atendimento",statusRevision:httpPaused.statusRevision+1});
    expect(await db.select().from(incidentEvents).where(and(eq(incidentEvents.incidentId,durable.id),eq(incidentEvents.eventType,"status_changed")))).toHaveLength(3);
    console.log("AXD_F284_DURABLE_HTTP_ENDPOINT_PASS");

    await assignUserRole({ ...scope, roleId: replacement.id });
    // Simulated reconnect with the previously cached browser cookie.
    for (const node of [a, b]) {
      const me = await centralRequest(node, "auth.me", authorized);
      expect(me.status).toBe(200);
      expect(me.data).toBeNull();
      expect((await centralRequest(node, "tenant.selection", authorized)).status).toBe(401);
      expect((await centralRequest(node, "access.me", authorized)).status).toBe(401);
      expect((await centralRequest(node, "incidents.list", { ...authorized, input: list })).status).toBe(401);
      expect((await centralRequest(node, "teams.recordLocation", {
        ...authorized, mutation: true, input: reconnectFix,
      })).status).toBe(401);
      expect((await writeSequence(node,sequenced)).status).toBe(401);
      expect((await move(node,"em_atendimento","pausada",resumed.statusRevision)).status).toBe(401);
      expect((await respond(node,secondDispatch.statusRevision,true)).status).toBe(401);
    }
    // Simulate a GPS operation which passed earlier HTTP authorization but
    // reaches the write boundary after the profile replacement committed.
    await expect(recordTeamLocation({
      ...gps,capturedAt:new Date(),userId:agent.id,session:dispatchSession,expectedTenantId:orgA.id,
    })).rejects.toThrow(/expirada ou revogada/);
    await expect(transitionIncident({
      incidentId:occurrence.id,actorUserId:agent.id,session:dispatchSession,
      expectedStatus:"em_atendimento",expectedStatusRevision:resumed.statusRevision,nextStatus:"pausada",
      note:"Synthetic delayed write after revocation",
    })).rejects.toThrow(/expirada ou revogada/);
    await expect(transitionIncidentDurableLab(durableCommand)).rejects.toThrow(/expirada ou revogada/);
    expect((await durableHttp(a,httpCommandId)).status).toBe(401);
    expect((await centralRequest(a,"incidents.durableQueueScope",authorized)).status).toBe(401);
    const [afterReplay]=await db.select().from(incidents).where(eq(incidents.id,occurrence.id));
    expect(afterReplay).toMatchObject({status:"em_atendimento",statusRevision:resumed.statusRevision});
    expect(await db.select().from(incidentEvents).where(and(
      eq(incidentEvents.incidentId,occurrence.id),eq(incidentEvents.eventType,"status_changed"),
    ))).toHaveLength(3);
    const locations = await db.select({ id: teamLocations.id }).from(teamLocations)
      .where(eq(teamLocations.teamId, team.id));
    expect(locations).toHaveLength(7);
    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received"),
    ))).toHaveLength(7);

    const again = await centralRequest(a, "auth.login", { mutation: true, input: { username, password } });
    expect(again.status).toBe(200);
    const fresh = again.setCookie?.split(";")[0];
    if (!fresh || !fresh.startsWith(COOKIE_NAME + "=")) throw new Error("PWA re-login cookie missing");
    expect((await centralRequest(b, "tenant.selection", { cookie: fresh, tenant: String(orgA.id) })).status).toBe(200);
    expect((await centralRequest(b, "incidents.list", { cookie: fresh, tenant: String(orgA.id), input: list })).status).toBe(403);
    expect((await centralRequest(b, "auth.logout", { cookie: fresh, mutation: true })).status).toBe(200);
    expect((await centralRequest(a, "tenant.selection", { cookie: fresh })).status).toBe(401);

    // Managed ordinary accounts must not recover legacy privileges or a
    // team-derived tenant after the last grant is removed.
    const activeRows = (await assignments(agent.id)).filter(row => row.active);
    expect(activeRows).toHaveLength(1);
    await setUserRoleAssignmentActive({ assignmentId: activeRows[0].id, active: false, actorUserId: admin.id });
    const [managedUser] = await db.select().from(users).where(eq(users.id, agent.id));
    const { getEffectiveAccess, hasPermission } = await import("./accessControl");
    const { listAuthorizedTenants } = await import("./tenantOperational");
    expect(await getEffectiveAccess(managedUser)).toMatchObject({ usesDynamicRoles: true, permissions: [], assignments: [] });
    expect(await hasPermission(managedUser, "occurrences.transition")).toBe(false);
    expect(await listAuthorizedTenants(managedUser)).toEqual([]);
    // Credential verification may still issue a cookie; the protected context
    // must reject that fresh session, including on a second HTTP process.
    const unassignedLogin = await centralRequest(a, "auth.login", { mutation: true, input: { username, password } });
    expect(unassignedLogin.status).toBe(200);
    const unassignedCookie = unassignedLogin.setCookie?.split(";")[0];
    if (!unassignedCookie) throw new Error("Managed-profile test cookie missing");
    for (const node of [a, b]) {
      expect((await centralRequest(node, "auth.me", { cookie: unassignedCookie })).data).toBeNull();
      expect((await centralRequest(node, "tenant.selection", { cookie: unassignedCookie })).status).toBe(401);
      expect((await centralRequest(node, "incidents.list", { cookie: unassignedCookie, tenant: String(orgA.id), input: list })).status).toBe(401);
    }
    // The existing administrative recovery path restores a valid grant.
    await assignUserRole({ ...scope, actorUserId: admin.id, roleId: role.id });
    expect((await centralRequest(b, "tenant.selection", { cookie: unassignedCookie })).status).toBe(401);
    const restoredLogin = await centralRequest(a, "auth.login", { mutation: true, input: { username, password } });
    expect(restoredLogin.status).toBe(200);
    const restoredCookie = restoredLogin.setCookie?.split(";")[0];
    if (!restoredCookie) throw new Error("Recovered-profile test cookie missing");
    expect((await centralRequest(b, "incidents.list", { cookie: restoredCookie, tenant: String(orgA.id), input: list })).status).toBe(200);
  } finally {
    const probes = b ? [a, b] : [a];
    const stopped = await Promise.allSettled(probes.map(probe => stopProbe(probe.child)));
    expect(stopped.every(result => result.status === "fulfilled")).toBe(true);
  }
}

async function delegatedHttpCase() {
  const f = await fixture();
  const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
  const [orgA] = await db.insert(organizations).values({ code: "http-a-" + suffix, name: "Synthetic A" }).$returningId();
  const [orgB] = await db.insert(organizations).values({ code: "http-b-" + suffix, name: "Synthetic B" }).$returningId();
  expect(await db.select().from(accessRoles).where(eq(accessRoles.code, "administrador"))).toHaveLength(0);
  const [adminRole] = await db.insert(accessRoles).values({
    code: "administrador", name: "Synthetic HTTP administrator", defaultScope: "organizacao",
  }).$returningId();
  let a: Probe | undefined;
  let b: Probe | undefined;
  try {
    const [operatorRole] = await db.insert(accessRoles).values({
      code: "http-op-" + suffix, name: "Synthetic HTTP operator", defaultScope: "organizacao",
    }).$returningId();
    for (const code of ["roles.assign", "occurrences.view"]) {
      const [existing] = await db.select({ id: accessPermissions.id })
        .from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: code.split(".")[0], action: code.split(".")[1],
      }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: adminRole.id, permissionId: permission.id });
      if (code === "occurrences.view")
        await db.insert(rolePermissions).values({ roleId: operatorRole.id, permissionId: permission.id });
      if (code === "roles.assign")
        await db.insert(rolePermissions).values({ roleId: f.newRole.id, permissionId: permission.id });
    }
    const [global] = await db.insert(users).values({
      openId: "http-global-" + suffix, passwordHash: syntheticHash, role: "admin", operationalRole: "administrador",
    }).$returningId();
    const [foreign] = await db.insert(users).values({
      openId: "http-foreign-" + suffix, passwordHash: syntheticHash,
    }).$returningId();
    await assignUserRole({ userId: global.id, roleId: f.newRole.id, actorUserId: global.id });
    await assignUserRole({ userId: f.other.id, roleId: adminRole.id, organizationId: orgA.id, actorUserId: global.id });
    const original = await assignUserRole({ userId: f.target.id, roleId: operatorRole.id, organizationId: orgA.id, actorUserId: global.id });
    const foreignGrant = await assignUserRole({ userId: foreign.id, roleId: operatorRole.id, organizationId: orgB.id, actorUserId: global.id });
    const cookie = async (id: number) => COOKIE_NAME + "=" + await createLocalSessionToken(id, syntheticHash);
    const actorCookie = await cookie(f.other.id);
    const targetCookie = await cookie(f.target.id);
    const foreignCookie = await cookie(foreign.id);
    const globalCookie = await cookie(global.id);
    a = await startProbe(true);
    b = await startProbe(true);
    const command = { userId: f.target.id, roleId: operatorRole.id, organizationId: orgA.id };
    const before = await assignments(f.target.id);
    const foreignBefore = await assignments(foreign.id);
    const beforeAudit = await auditCount(f.other.id);
    const send = (probe: Probe, procedure: string, input: unknown, session?: string) =>
      centralRequest(probe, procedure, { mutation: true, input, cookie: session });
    expect((await send(a, "access.assignRole", command)).status).toBe(401);
    expect((await send(a, "access.assignRole", command, targetCookie)).status).toBe(403);
    expect((await send(a, "access.assignRole", { ...command, organizationId: orgB.id }, actorCookie)).status).toBe(403);
    expect((await send(a, "access.assignRole", { ...command, userId: foreign.id }, actorCookie)).status).toBe(403);
    expect((await send(a, "access.setAssignmentActive", { assignmentId: foreignGrant.id, active: false }, actorCookie)).status).toBe(403);
    expect((await centralRequest(a, "access.assignRole", { mutation: true, input: command, cookie: actorCookie, crossSite: true })).status).toBe(403);
    expect(await assignments(f.target.id)).toEqual(before);
    expect(await assignments(foreign.id)).toEqual(foreignBefore);
    expect(await auditCount(f.other.id)).toBe(beforeAudit);
    expect((await centralRequest(b, "auth.me", { cookie: targetCookie })).data).toHaveProperty("id", f.target.id);

    const invalidProbe = await startProbe(true, true);
    try {
      const blockedAssign = await send(invalidProbe, "access.assignRole", command, globalCookie);
      const blockedToggle = await send(invalidProbe, "access.setAssignmentActive", { assignmentId: original.id, active: false }, globalCookie);
      expect(blockedAssign.status).toBe(403);
      expect(blockedToggle.status).toBe(403);
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await auditCount(f.other.id)).toBe(beforeAudit);
    } finally { await stopProbe(invalidProbe.child); }
    const legacyProbe = await startProbe(false);
    try {
      const legacyBefore = await assignments(f.target.id);
      const legacyAudit = await auditCount(f.other.id);
      expect((await send(legacyProbe, "access.assignRole", command)).status).toBe(401);
      expect((await send(legacyProbe, "access.assignRole", command, targetCookie)).status).toBe(403);
      expect((await send(legacyProbe, "access.setAssignmentActive", { assignmentId: original.id, active: false }, targetCookie)).status).toBe(403);
      // The organizational actor has roles.assign, but legacy mode must
      // not become a route around the isolated delegation constraints.
      expect((await send(legacyProbe, "access.assignRole", { ...command, userId: foreign.id }, actorCookie)).status).toBe(403);
      expect((await send(legacyProbe, "access.setAssignmentActive", { assignmentId: foreignGrant.id, active: false }, actorCookie)).status).toBe(403);
      expect(await assignments(f.target.id)).toEqual(legacyBefore);
      expect(await assignments(foreign.id)).toEqual(foreignBefore);
      expect(await auditCount(f.other.id)).toBe(legacyAudit);
    } finally { await stopProbe(legacyProbe.child); }
    const granted = await send(a, "access.assignRole", command, actorCookie);
    expect(granted.status).toBe(200);
    expect((await assignments(f.target.id)).filter(row => row.active)).toMatchObject([{ roleId: operatorRole.id, organizationId: orgA.id }]);
    expect((await centralRequest(b, "auth.me", { cookie: targetCookie })).data).toBeNull();
    const freshTarget = await cookie(f.target.id);
    expect((await send(b, "access.setAssignmentActive", { assignmentId: original.id, active: true }, actorCookie)).status).toBe(200);
    expect((await assignments(f.target.id)).filter(row => row.active).map(row => row.id)).toEqual([original.id]);
    expect((await centralRequest(a, "auth.me", { cookie: freshTarget })).data).toBeNull();
    const beforeDisable = await cookie(f.target.id);
    expect((await send(a, "access.setAssignmentActive", { assignmentId: original.id, active: false }, actorCookie)).status).toBe(200);
    expect((await assignments(f.target.id)).filter(row => row.active)).toHaveLength(0);
    expect((await centralRequest(b, "auth.me", { cookie: beforeDisable })).data).toBeNull();
    expect((await send(a, "access.setAssignmentActive", { assignmentId: original.id, active: true }, actorCookie)).status).toBe(403);
    // Explicit global grant, not a fallback to the legacy write path.
    expect((await send(b, "access.setAssignmentActive", { assignmentId: original.id, active: true }, globalCookie)).status).toBe(200);
    const recovered = await cookie(f.target.id);
    expect((await centralRequest(a, "auth.me", { cookie: recovered })).data).toHaveProperty("id", f.target.id);
    expect((await centralRequest(b, "auth.me", { cookie: foreignCookie })).data).toHaveProperty("id", foreign.id);
    expect(await assignments(foreign.id)).toEqual(foreignBefore);
    expect(await auditCount(f.other.id)).toBe(beforeAudit + 1);
    // Concurrent HTTP assignments through independent processes must leave
    // exactly one active profile, even if one transaction reports conflict.
    const beforeRace = await assignments(f.target.id);
    const raceAudit = await auditCount(f.other.id);
    const race = await Promise.all([
      send(a, "access.assignRole", command, actorCookie),
      send(b, "access.assignRole", command, actorCookie),
    ]);
    expect(race.every(result => [200, 409].includes(result.status))).toBe(true);
    const committed = race.filter(result => result.status === 200).length;
    expect(committed).toBeGreaterThanOrEqual(1);
    const afterRace = await assignments(f.target.id);
    expect(afterRace.filter(row => row.active)).toMatchObject([
      { roleId: operatorRole.id, organizationId: orgA.id, activeUserId: f.target.id },
    ]);
    expect(afterRace).toHaveLength(beforeRace.length + committed);
    expect(await auditCount(f.other.id)).toBe(raceAudit + committed);
    expect((await centralRequest(b, "auth.me", { cookie: recovered })).data).toBeNull();
    expect((await centralRequest(a, "auth.me", { cookie: foreignCookie })).data).toHaveProperty("id", foreign.id);
    expect(await assignments(foreign.id)).toEqual(foreignBefore);
    expect((await centralRequest(a, "auth.logout", { cookie: actorCookie, mutation: true })).status).toBe(200);
    expect((await send(b, "access.assignRole", command, actorCookie)).status).toBe(401);

    // Race a fresh delegated session against explicit global removal of its
    // administrative profile. The winner may commit, but a revoked actor
    // must never create further assignments on either HTTP process.
    const renewedActorCookie = await cookie(f.other.id);
    const beforeRevocationRace = await assignments(f.target.id);
    const beforeRevocationAudit = await auditCount(f.other.id);
    const demote = { userId: f.other.id, roleId: operatorRole.id, organizationId: orgA.id };
    const [delegated, demotion] = await Promise.all([
      send(a, "access.assignRole", command, renewedActorCookie),
      send(b, "access.assignRole", demote, globalCookie),
    ]);
    expect([200, 401, 403, 409]).toContain(delegated.status);
    expect([200, 409]).toContain(demotion.status);
    if (demotion.status === 409) {
      // Explicit new test request after the race, not a production retry.
      expect((await send(b, "access.assignRole", demote, globalCookie)).status).toBe(200);
    }
    const delegatedCommits = delegated.status === 200 ? 1 : 0;
    const afterRevocationRace = await assignments(f.target.id);
    expect(afterRevocationRace).toHaveLength(beforeRevocationRace.length + delegatedCommits);
    expect(afterRevocationRace.filter(row => row.active)).toMatchObject([
      { roleId: operatorRole.id, organizationId: orgA.id, activeUserId: f.target.id },
    ]);
    expect(await auditCount(f.other.id)).toBe(beforeRevocationAudit + delegatedCommits);
    expect((await assignments(f.other.id)).filter(row => row.active)).toMatchObject([
      { roleId: operatorRole.id, organizationId: orgA.id, activeUserId: f.other.id },
    ]);
    const demotedCookie = await cookie(f.other.id);
    for (const probe of [a, b]) {
      expect((await send(probe, "access.assignRole", command, renewedActorCookie)).status).toBe(401);
      expect((await send(probe, "access.assignRole", command, demotedCookie)).status).toBe(403);
    }
    expect(await assignments(f.target.id)).toEqual(afterRevocationRace);
    expect(await auditCount(f.other.id)).toBe(beforeRevocationAudit + delegatedCommits);
    expect(await assignments(foreign.id)).toEqual(foreignBefore);
    expect((await centralRequest(b, "auth.me", { cookie: foreignCookie })).data).toHaveProperty("id", foreign.id);
  } finally {
    const probes = [a, b].filter((probe): probe is Probe => probe !== undefined);
    const stopped = await Promise.allSettled(probes.map(probe => stopProbe(probe.child)));
    await db.delete(accessRoles).where(eq(accessRoles.id, adminRole.id));
    expect(stopped.every(result => result.status === "fulfilled")).toBe(true);
  }
}

describe("R004 — real MySQL role replacement and session revocation", () => {
  it("creates vehicle, tenant scope and audit atomically and rejects a concurrent cross-tenant team transfer", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const constraint = "r004_vehicle_scope_" + suffix;
    const prefix = "rollback-" + suffix;
    const racePrefix = "transfer-" + suffix;
    let actorId: number | undefined;
    let teamId: number | undefined;
    let orgIds: number[] = [];
    const clients: Connection[] = [];
    let checkInstalled = false;
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      const expectedActor = { role: "admin", operationalRole: "administrador", teamId: null } as const;
      const [actor] = await db.insert(users).values({ openId: "r004-vehicle-" + suffix, passwordHash: syntheticHash, ...expectedActor }).$returningId();
      actorId = actor.id;
      const session = identity(actor.id);
      await registerLocalAuthSession(session, syntheticHash);
      const ids = await db.insert(organizations).values([
        { code: "veh-a-" + suffix, name: "Synthetic vehicle A" },
        { code: "veh-b-" + suffix, name: "Synthetic vehicle B" },
        { code: "veh-c-" + suffix, name: "Synthetic vehicle inactive", active: false },
      ]).$returningId();
      orgIds = ids.map(row => row.id);
      const [orgA, orgB, inactiveOrg] = orgIds;
      const [team] = await db.insert(teams).values({
        code: "veh-team-" + suffix, name: "Synthetic vehicle team", agency: "CI", organizationId: orgA,
      }).$returningId();
      teamId = team.id;
      const input = { prefix, licensePlate: "V" + suffix, type: "CI", teamId, actorUserId: actor.id, expectedActor, session };
      const vehicleRows = (value: string) => db.select().from(vehicles).where(eq(vehicles.prefix, value));
      const vehicleAudits = () => db.select().from(auditLogs).where(and(
        eq(auditLogs.resourceType, "vehicle"), eq(auditLogs.action, "create"), eq(auditLogs.actorUserId, actor.id),
      ));
      // A real CHECK on the disposable schema makes the tenant-link INSERT
      // fail after the vehicle INSERT. The vehicle and audit must not survive.
      expect(Number.isSafeInteger(orgA) && orgA > 0).toBe(true);
      await connection!.query(`ALTER TABLE vehicle_tenant_scopes ADD CONSTRAINT \`${constraint}\` CHECK (organization_id <> ${orgA})`);
      checkInstalled = true;
      const [failed] = await Promise.allSettled([createVehicleForTenant(orgA, input)]);
      expect(failed.status).toBe("rejected");
      if (failed.status === "rejected") {
        let error: unknown = failed.reason;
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
      expect(await vehicleRows(prefix)).toHaveLength(0);
      expect(await vehicleAudits()).toHaveLength(0);
      expect(await db.select().from(vehicleTenantScopes).where(eq(vehicleTenantScopes.organizationId, orgA))).toHaveLength(0);
      await connection!.query(`ALTER TABLE vehicle_tenant_scopes DROP CHECK \`${constraint}\``);
      checkInstalled = false;
      // Retry the identical unique prefix/plate successfully after rollback.
      const created = await createVehicleForTenant(orgA, input);
      expect(await vehicleRows(prefix)).toHaveLength(1);
      expect(await db.select().from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId, created.id)))
        .toMatchObject([{ vehicleId: created.id, organizationId: orgA }]);
      expect(await vehicleAudits()).toHaveLength(1);
      const raceInput = { ...input, prefix: racePrefix, licensePlate: "T" + suffix };
      await expect(createVehicleForTenant(inactiveOrg, { ...raceInput, teamId: undefined })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(createVehicleForTenant(orgB, raceInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
      // Hold an actual cross-tenant team update on a separate connection.
      // Creation must block on the team SELECT FOR SHARE, then re-evaluate
      // the committed organization and reject instead of using a stale check.
      for (let i = 0; i < 2; i++) {
        const client = await createConnection(settings());
        clients.push(client);
        await client.query("SET SESSION time_zone = '+00:00'");
        await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query("SET SESSION innodb_lock_wait_timeout = 12");
      }
      const [transferring, creating] = clients;
      await transferring.beginTransaction();
      // Synthetic fixture transfer only; no operational transfer route implied.
      await transferring.query("UPDATE teams SET organization_id = ? WHERE id = ?", [orgB, teamId]);
      const [threads] = await creating.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      setDbForTesting(drizzle({ client: creating }));
      pending = Promise.allSettled([createVehicleForTenant(orgA, raceInput)]);
      await observeWaitingUserLock(Number(threads[0].id), query => {
        const normalized = query.toLowerCase();
        return normalized.includes("from `teams`") && normalized.includes("for share");
      });
      await transferring.commit();
      const [result] = await pending;
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "FORBIDDEN" });
      expect(await vehicleRows(racePrefix)).toHaveLength(0);
      expect(await vehicleAudits()).toHaveLength(1);
    } finally {
      // Restore the lock/DDL state before fixture removal, even on assertion failure.
      await clients[0]?.rollback();
      await pending;
      setDbForTesting(db);
      for (const client of clients) await client.end();
      if (checkInstalled) await connection!.query(`ALTER TABLE vehicle_tenant_scopes DROP CHECK \`${constraint}\``);
      if (actorId !== undefined)
        await db.delete(auditLogs).where(eq(auditLogs.actorUserId, actorId));
      // vehicles delete their tenant-scope row through its ON DELETE CASCADE.
      await db.delete(vehicles).where(eq(vehicles.prefix, racePrefix));
      await db.delete(vehicles).where(eq(vehicles.prefix, prefix));
      if (teamId !== undefined) await db.delete(teams).where(eq(teams.id, teamId));
      for (const id of orgIds) await db.delete(organizations).where(eq(organizations.id, id));
      if (actorId !== undefined) {
        await db.delete(localAuthSessions).where(eq(localAuthSessions.userId, actorId));
        await db.delete(users).where(eq(users.id, actorId));
      }
    }
  }, 35000);

  async function teamMutationFixture(resource: "teams" | "vehicles" = "teams") {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [organization] = await db.insert(organizations).values({ code: "tw-" + suffix, name: "Synthetic team-write organization" }).$returningId();
    const [otherOrganization] = await db.insert(organizations).values({ code: "tw-other-" + suffix, name: "Synthetic different organization" }).$returningId();
    const [team] = await db.insert(teams).values({
      code: "tw-" + suffix, name: "Synthetic team write", agency: "CI", status: "disponivel", organizationId: organization.id,
    }).$returningId();
    const [role] = await db.insert(accessRoles).values({
      code: "tw-role-" + suffix, name: "Synthetic teams manager", defaultScope: "organizacao",
    }).$returningId();
    const permissionCode = resource + ".manage";
    const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, permissionCode)).limit(1);
    const permission = existing ?? (await db.insert(accessPermissions).values({ code: permissionCode, resource, action: "manage" }).$returningId())[0];
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    const expectedActor = { role: "user", operationalRole: "operador", teamId: null } as const;
    const actors = [];
    for (const label of ["first", "second"]) {
      const [actor] = await db.insert(users).values({
        openId: "tw-" + label + "-" + suffix, passwordHash: syntheticHash, ...expectedActor,
      }).$returningId();
      await db.insert(userRoleAssignments).values({ userId: actor.id, roleId: role.id, organizationId: organization.id, activeUserId: actor.id });
      const session = identity(actor.id);
      await registerLocalAuthSession(session, syntheticHash);
      actors.push({ teamId: team.id, actorUserId: actor.id, expectedActor, expectedTenantId: organization.id, session });
    }
    return { organization, otherOrganization, team, role, permission, actors };
  }

  it("requires current global ALRT approval and exact workflow tenant permissions", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const adminSnapshot = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const scopedSnapshot = { role: "user", operationalRole: "administrador", teamId: null } as const;
    const [admin] = await db.insert(users).values({ openId: "wf-admin-" + suffix, passwordHash: syntheticHash, ...adminSnapshot }).$returningId();
    const [scoped] = await db.insert(users).values({ openId: "wf-scoped-" + suffix, passwordHash: syntheticHash, ...scopedSnapshot }).$returningId();
    const [orgA] = await db.insert(organizations).values({ code: "wf-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "wf-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [role] = await db.insert(accessRoles).values({ code: "wf-role-" + suffix, name: "Synthetic tenant admin", defaultScope: "organizacao" }).$returningId();
    for (const code of ["integrations.view", "workflow.view", "workflow.create", "workflow.edit", "workflow.activate", "workflow.delete", "workflow.execute", "occurrences.create"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({ code, resource: code.split(".")[0], action: code.split(".")[1] }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    }
    await db.insert(userRoleAssignments).values({ userId: scoped.id, roleId: role.id, organizationId: orgA.id, activeUserId: scoped.id });
    const adminSession = identity(admin.id), scopedSession = identity(scoped.id);
    await registerLocalAuthSession(adminSession, syntheticHash); await registerLocalAuthSession(scopedSession, syntheticHash);
    const adminAuth = { session: adminSession, expectedActor: adminSnapshot };
    const scopedAuth = { session: scopedSession, expectedActor: scopedSnapshot };
    const adminUser = (await db.select().from(users).where(eq(users.id, admin.id)))[0];
    const scopedUser = (await db.select().from(users).where(eq(users.id, scoped.id)))[0];
    await assertGlobalPermission(adminUser, "integrations.view");
    await expect(assertGlobalPermission(scopedUser, "integrations.view")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await assertOrganizationPermission(scopedUser, "workflow.view", orgA.id);
    await expect(assertOrganizationPermission(scopedUser, "workflow.view", orgB.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(assertIntegrationApprovalAdministrator(scopedUser)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const alrt = await activateAlrtHomologationConnection({ actorUserId: admin.id }, adminAuth);
    const beforeAlrt = await db.select().from(integrationConnections).where(eq(integrationConnections.id, alrt.id));
    await expect(approveAlrtProductionReadiness({ actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(integrationConnections).where(eq(integrationConnections.id, alrt.id))).toEqual(beforeAlrt);
    // Dedicated disposable MySQL only; this preapproval cannot enable external calls.
    expect(await approveAlrtProductionReadiness({ actorUserId: admin.id }, adminAuth)).toMatchObject({ simulationOnly: true, activationAllowed: false, externalRequestsEnabled: false });
    const a = await createSimulatedWorkflowForTenant({ name: "Synthetic A", organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth);
    const b = await createSimulatedWorkflowForTenant({ name: "Synthetic B", organizationId: orgB.id, actorUserId: admin.id }, adminAuth);
    const definition = { nodes: [{ id: "trigger-1", type: "trigger.manual", label: "Manual", position: { x: 0, y: 0 }, configuration: { mode: "simulacao", inputLabel: "test" } }], edges: [], metadata: { mode: "simulacao", definitionVersion: 1 } };
    const revised = await updateSimulatedWorkflowForTenant({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id, name: "Synthetic A revised", definition }, scopedAuth);
    expect(revised.version).toBe(2);
    await setSimulatedWorkflowActive({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id, active: true }, scopedAuth);
    const execution = await executeSimulatedWorkflow({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth);
    expect(execution.status).toBe("concluida");
    const beforeB = await db.select().from(workflows).where(eq(workflows.id, b.id));
    await expect(createSimulatedWorkflowForTenant({ name: "Denied B", organizationId: orgB.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateSimulatedWorkflowForTenant({ workflowId: b.id, organizationId: orgA.id, actorUserId: scoped.id, name: "Denied B" }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(deleteSimulatedWorkflowForTenant({ workflowId: b.id, organizationId: orgB.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(workflows).where(eq(workflows.id, b.id))).toEqual(beforeB);
    const eventData = { correlationId: "cor-" + suffix, category: "Synthetic category", priority: "media" as const, description: "Synthetic review", address: "Synthetic address", latitude: "-27.0000000", longitude: "-48.0000000" };
    const [event] = await db.insert(alrtIncomingEvents).values({ ...eventData, eventId: "evt-"+suffix, idempotencyKey: "idem-"+suffix, sourceEnvironment: "homologacao", eventType: "alert.created", schemaVersion: "v1", reportedAt: new Date(), payloadDigest: "a".repeat(64) }).$returningId();
    const [review] = await db.insert(externalIncidentReviews).values({ ...eventData, incomingEventId: event.id, workflowId: a.id, workflowVersionId: revised.versionId }).$returningId();
    await expect(confirmExternalIncidentReview({ reviewId: review.id, organizationId: orgB.id, actorUserId: admin.id }, adminAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const confirmation = await confirmExternalIncidentReview({ reviewId: review.id, organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth);
    expect(await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, confirmation.incident.id))).toMatchObject([{ organizationId: orgA.id }]);
    await expect(confirmExternalIncidentReview({ reviewId: review.id, organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "CONFLICT" });
    const beforeVersions = await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, a.id));
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(scopedSession.jti)));
    await expect(updateSimulatedWorkflowForTenant({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id, name: "Revoked" }, scopedAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(setSimulatedWorkflowActive({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id, active: false }, scopedAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(executeSimulatedWorkflow({ workflowId: a.id, organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(retrySimulatedWorkflowExecution({ executionId: execution.executionId, organizationId: orgA.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, a.id))).toEqual(beforeVersions);
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(adminSession.jti)));
    await expect(approveAlrtProductionReadiness({ actorUserId: admin.id }, adminAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  }, 35000);

  it("reconciles durable profile-photo reservations without exposing keys or deleting objects", async () => {
    const [user] = await db.insert(users).values({ openId: "photo-"+randomUUID(), passwordHash: syntheticHash }).$returningId();
    const old = new Date(Date.now() - 60 * 60_000);
    const rows = (["reserved", "committed", "cleanup_required", "committed", "reserved"] as const).map((state, index) => {
      const attemptId = randomUUID();
      return { attemptId, storageKey: "profile-photos/"+user.id+"/"+attemptId+".png", userId: user.id, actorUserId: user.id, state, updatedAt: index === 4 ? new Date() : old };
    });
    await db.insert(profilePhotoUploadAttempts).values(rows);
    await db.insert(userProfiles).values({ userId: user.id, avatarStorageKey: rows[3].storageKey, avatarContentType: "image/png" });
    const result = await listProfilePhotoReconciliationCandidates({ page: 1, pageSize: 100 });
    const own = result.items.filter(item => item.userId === user.id);
    expect(own.map(item => item.attemptId).sort()).toEqual(rows.slice(0,3).map(row => row.attemptId).sort());
    expect(own.every(item => !("storageKey" in item))).toBe(true);
    expect(await db.select().from(profilePhotoUploadAttempts).where(eq(profilePhotoUploadAttempts.userId, user.id))).toHaveLength(5);
  }, 15000);

  it("guards global integration catalog writes against scoped grants and revoked sessions", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const adminSnapshot = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const scopedSnapshot = { role: "user", operationalRole: "operador", teamId: null } as const;
    const [admin] = await db.insert(users).values({ openId: "int-admin-" + suffix, passwordHash: syntheticHash, ...adminSnapshot }).$returningId();
    const [scoped] = await db.insert(users).values({ openId: "int-scoped-" + suffix, passwordHash: syntheticHash, ...scopedSnapshot }).$returningId();
    const [org] = await db.insert(organizations).values({ code: "int-org-" + suffix, name: "Synthetic integration scope" }).$returningId();
    const [role] = await db.insert(accessRoles).values({ code: "int-role-" + suffix, name: "Synthetic scoped integration grants", defaultScope: "organizacao" }).$returningId();
    for (const code of ["integrations.manage", "webhook.manage", "credentials.manage", "apidocs.test", "users.edit"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({ code, resource: code.split(".")[0], action: code.split(".")[1] }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    }
    await db.insert(userRoleAssignments).values({ userId: scoped.id, roleId: role.id, organizationId: org.id, activeUserId: scoped.id });
    const adminSession = identity(admin.id), scopedSession = identity(scoped.id);
    await registerLocalAuthSession(adminSession, syntheticHash); await registerLocalAuthSession(scopedSession, syntheticHash);
    const adminAuth = { session: adminSession, expectedActor: adminSnapshot };
    const scopedAuth = { session: scopedSession, expectedActor: scopedSnapshot };
    const command = { code: "int-" + suffix, name: "Synthetic connection", connectionType: "http", baseUrl: "https://example.invalid" };
    const webhook = { name: "Synthetic webhook", method: "POST", path: "/ci-" + suffix };
    const credential = { name: "Synthetic credential", credentialType: "placeholder" };
    const document = JSON.stringify({ openapi: "3.0.3", info: { title: "Synthetic integration API", version: "1.0" }, paths: { "/ping": { get: { operationId: "ping", responses: { "200": { description: "OK" } } } } } });
    const connection = await createSimulatedIntegrationConnection({ ...command, actorUserId: admin.id }, adminAuth);
    const hook = await createSimulatedIntegrationWebhook({ ...webhook, actorUserId: admin.id }, adminAuth);
    const cred = await createSimulatedIntegrationCredential({ ...credential, actorUserId: admin.id }, adminAuth);
    const spec = await importSimulatedOpenapiSpec({ document, format: "json", actorUserId: admin.id }, adminAuth);
    const [operation] = await db.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.specId, spec.specId));
    expect(operation).toBeDefined();
    // Two independent actors/connections contend on the same operation row.
    const [secondAdmin] = await db.insert(users).values({ openId: "int-admin-2-" + suffix, passwordHash: syntheticHash, ...adminSnapshot }).$returningId();
    const secondSession = identity(secondAdmin.id); await registerLocalAuthSession(secondSession, syntheticHash);
    const clients: Connection[] = [];
    let gate: ReturnType<typeof pauseAtUserLock> | undefined;
    let first: Promise<PromiseSettledResult<unknown>[]> | undefined, second: Promise<PromiseSettledResult<unknown>[]> | undefined;
    const operationLock = (query: string) => query.toLowerCase().includes("from `integration_openapi_operations`") && query.toLowerCase().includes("for update");
    try {
      for (let i = 0; i < 2; i++) {
        const client = await createConnection(settings()); clients.push(client);
        await client.query("SET SESSION innodb_lock_wait_timeout = 12");
      }
      const [rows] = await clients[1].query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      gate = pauseAtUserLock(clients[0], operationLock);
      setDbForTesting(gate.database);
      first = Promise.allSettled([generateSimulatedConnectorFromOpenapiOperation({ operationId: operation.id, actorUserId: admin.id }, adminAuth)]);
      await deadline(gate.locked.promise, "OpenAPI connector operation lock");
      setDbForTesting(drizzle({ client: clients[1] }));
      second = Promise.allSettled([generateSimulatedConnectorFromOpenapiOperation({ operationId: operation.id, actorUserId: secondAdmin.id }, { session: secondSession, expectedActor: adminSnapshot })]);
      await observeWaitingUserLock(Number(rows[0].id), operationLock);
      gate.release.resolve();
      const [firstResult] = await first, [secondResult] = await second;
      expect(firstResult.status).toBe("fulfilled");
      expect(secondResult.status).toBe("fulfilled");
      if (firstResult.status === "fulfilled" && secondResult.status === "fulfilled") {
        expect(firstResult.value).toMatchObject({ created: true });
        expect(secondResult.value).toEqual({ connectionId: (firstResult.value as { connectionId: number }).connectionId, created: false });
      }
    } finally {
      gate?.release.resolve(); await first; await second; setDbForTesting(db);
      for (const client of clients) await client.end();
    }
    const [generatedOperation] = await db.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.id, operation.id));
    expect(generatedOperation.generatedConnectionId).not.toBeNull();
    expect(await generateSimulatedConnectorFromOpenapiOperation({ operationId: operation.id, actorUserId: admin.id }, adminAuth)).toEqual({ connectionId: generatedOperation.generatedConnectionId, created: false });
    expect(await simulateOpenapiOperationTest({ operationId: operation.id, actorUserId: admin.id }, adminAuth)).toMatchObject({ status: 202, response: { externalRequests: 0 } });
    const snapshot = async () => ({
      connections: await db.select().from(integrationConnections).where(eq(integrationConnections.createdByUserId, admin.id)),
      hooks: await db.select().from(integrationWebhooks).where(eq(integrationWebhooks.createdByUserId, admin.id)),
      credentials: await db.select().from(integrationCredentials).where(eq(integrationCredentials.createdByUserId, admin.id)),
      specs: await db.select().from(integrationOpenapiSpecs).where(eq(integrationOpenapiSpecs.createdByUserId, admin.id)),
      operation: await db.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.id, operation.id)),
      audits: await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, admin.id)),
      scopedAudits: await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, scoped.id)),
    });
    const before = await snapshot();
    const denied = async (actorUserId: number, auth: typeof adminAuth | typeof scopedAuth, code: string) => {
      const requests = [
        () => createSimulatedIntegrationConnection({ ...command, code: "denied-" + suffix, actorUserId }, auth),
        () => updateSimulatedIntegrationConnection({ ...command, connectionId: connection.id, name: "Denied", actorUserId }, auth),
        () => deleteSimulatedIntegrationConnection({ connectionId: connection.id, actorUserId }, auth),
        () => activateAlrtHomologationConnection({ actorUserId }, auth),
        () => createSimulatedIntegrationWebhook({ ...webhook, path: "/denied-" + suffix, actorUserId }, auth),
        () => deleteSimulatedIntegrationWebhook({ webhookId: hook.id, actorUserId }, auth),
        () => createSimulatedIntegrationCredential({ ...credential, actorUserId }, auth),
        () => deleteSimulatedIntegrationCredential({ credentialId: cred.id, actorUserId }, auth),
        () => importSimulatedOpenapiSpec({ document, format: "json", actorUserId }, auth),
        () => generateSimulatedConnectorFromOpenapiOperation({ operationId: operation.id, actorUserId }, auth),
        () => simulateOpenapiOperationTest({ operationId: operation.id, actorUserId }, auth),
      ];
      for (const request of requests) await expect(request()).rejects.toMatchObject({ code });
    };
    await denied(scoped.id, scopedAuth, "FORBIDDEN");
    const photo = { userId: admin.id, actorUserId: scoped.id, fileName: "synthetic.png", contentType: "image/png", dataBase64: Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).toString("base64") };
    // No storage credentials or external upload: denied at the DB boundary.
    await expect(uploadUserProfilePhoto(photo, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(uploadUserProfilePhoto({ ...photo, actorUserId: admin.id, userId: 2147483647 }, adminAuth)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(adminSession.jti)));
    await denied(admin.id, adminAuth, "UNAUTHORIZED");
    await expect(uploadUserProfilePhoto({ ...photo, actorUserId: admin.id }, adminAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await snapshot()).toEqual(before);
    expect(await db.select().from(userProfiles).where(eq(userProfiles.userId, admin.id))).toHaveLength(0);
    const fresh = identity(admin.id); await registerLocalAuthSession(fresh, syntheticHash);
    const freshAuth = { ...adminAuth, session: fresh };
    await updateSimulatedIntegrationConnection({ ...command, connectionId: connection.id, name: "Allowed rename", actorUserId: admin.id }, freshAuth);
    await deleteSimulatedIntegrationWebhook({ webhookId: hook.id, actorUserId: admin.id }, freshAuth);
    await deleteSimulatedIntegrationCredential({ credentialId: cred.id, actorUserId: admin.id }, freshAuth);
    await deleteSimulatedIntegrationConnection({ connectionId: connection.id, actorUserId: admin.id }, freshAuth);
    expect(await db.select().from(integrationConnections).where(eq(integrationConnections.id, connection.id))).toHaveLength(0);
  }, 35000);

  it("enforces organization configuration scope, valid hierarchy and global settings authorization", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const adminSnapshot = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const ordinarySnapshot = { role: "user", operationalRole: "operador", teamId: null } as const;
    const [admin] = await db.insert(users).values({ openId: "org-admin-" + suffix, passwordHash: syntheticHash, ...adminSnapshot }).$returningId();
    const [scoped] = await db.insert(users).values({ openId: "org-scoped-" + suffix, passwordHash: syntheticHash, ...ordinarySnapshot }).$returningId();
    const adminSession = identity(admin.id), scopedSession = identity(scoped.id);
    await registerLocalAuthSession(adminSession, syntheticHash);
    await registerLocalAuthSession(scopedSession, syntheticHash);
    const adminAuth = { session: adminSession, expectedActor: adminSnapshot };
    const scopedAuth = { session: scopedSession, expectedActor: ordinarySnapshot };
    const a = await createOrganization({ code: "oc_a_" + suffix, name: "Synthetic organization A", actorUserId: admin.id }, adminAuth);
    const b = await createOrganization({ code: "oc_b_" + suffix, name: "Synthetic organization B", actorUserId: admin.id }, adminAuth);
    const [role] = await db.insert(accessRoles).values({ code: "oc_role_" + suffix, name: "Synthetic scoped configuration", defaultScope: "organizacao" }).$returningId();
    const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, "system.configure")).limit(1);
    const permission = existing ?? (await db.insert(accessPermissions).values({ code: "system.configure", resource: "system", action: "configure" }).$returningId())[0];
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    await db.insert(userRoleAssignments).values({ userId: scoped.id, roleId: role.id, organizationId: a.id, activeUserId: scoped.id });
    const unit = { type: "unidade" as const, code: "oc_unit_" + suffix, name: "Synthetic unit" };
    const parent = await createOrganizationalUnit({ ...unit, organizationId: a.id, actorUserId: scoped.id }, scopedAuth);
    const foreign = await createOrganizationalUnit({ ...unit, organizationId: b.id, actorUserId: admin.id }, adminAuth);
    const child = await createOrganizationalUnit({ ...unit, code: "oc_child_" + suffix, organizationId: a.id, parentId: parent.id, actorUserId: scoped.id }, scopedAuth);
    await updateOrganization({ organizationId: a.id, code: "oc_a_" + suffix, name: "Synthetic renamed A", actorUserId: scoped.id }, scopedAuth);
    // The uniqueness key is per company. This code exists in B but not A.
    await updateOrganizationalUnit({ ...unit, unitId: foreign.id, code: "oc_shared_" + suffix, actorUserId: admin.id }, adminAuth);
    await updateOrganizationalUnit({ ...unit, unitId: child.id, code: "oc_shared_" + suffix, parentId: parent.id, actorUserId: scoped.id }, scopedAuth);
    const beforeUnits = await db.select().from(organizationalUnits).where(eq(organizationalUnits.organizationId, a.id));
    const auditCount = async (id: number) => (await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, id))).length;
    const auditBefore = await auditCount(scoped.id);
    const deniedUnit = { ...unit, code: "oc_denied_" + suffix, actorUserId: scoped.id };
    await expect(createOrganization({ code: "oc_denied_" + suffix, name: "Denied global creation", actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createOrganization({ code: "oc_init_" + suffix, name: "Denied repeat bootstrap", actorUserId: admin.id, initializeOnly: true }, adminAuth)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(updateOrganization({ organizationId: b.id, code: "oc_b_" + suffix, name: "Denied rename", actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createOrganizationalUnit({ ...deniedUnit, organizationId: b.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createOrganizationalUnit({ ...deniedUnit, organizationId: a.id, parentId: foreign.id }, scopedAuth)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(createOrganizationalUnit({ ...deniedUnit, organizationId: a.id, parentId: 2147483647 }, scopedAuth)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(updateOrganizationalUnit({ ...unit, unitId: parent.id, parentId: child.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(updateOrganizationalUnit({ ...unit, unitId: parent.id, parentId: foreign.id, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const map = { centerLatitude: -27.0976, centerLongitude: -48.9104, defaultZoom: 13, mapType: "roadmap" as const, trafficEnabled: true, autoFitEnabled: true, fallbackMode: "automatic" as const };
    await updateGeneralMapSettings({ ...map, actorUserId: admin.id }, adminAuth);
    const beforeMap = await db.select().from(generalSettings).where(eq(generalSettings.id, 1));
    await expect(updateGeneralMapSettings({ ...map, trafficEnabled: false, actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Destructive operation is never executed here: denied before deletion.
    await expect(resetSolutionOperationalData({ scope: "operational", confirmation: SOLUTION_RESET_CONFIRMATIONS.operational, reason: "Synthetic denied reset regression", actorUserId: scoped.id }, scopedAuth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(organizationalUnits).where(eq(organizationalUnits.organizationId, a.id))).toEqual(beforeUnits);
    expect(await db.select().from(generalSettings).where(eq(generalSettings.id, 1))).toEqual(beforeMap);
    expect(await auditCount(scoped.id)).toBe(auditBefore);
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(adminSession.jti)));
    await expect(updateGeneralMapSettings({ ...map, trafficEnabled: false, actorUserId: admin.id }, adminAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(resetSolutionOperationalData({ scope: "operational", confirmation: SOLUTION_RESET_CONFIRMATIONS.operational, reason: "Synthetic revoked session reset regression", actorUserId: admin.id }, adminAuth)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await db.select().from(generalSettings).where(eq(generalSettings.id, 1))).toEqual(beforeMap);
  }, 35000);

  it("serializes concurrent same-organization reparenting and rejects the resulting cycle", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const expectedActor = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const actors = [];
    for (const label of ["a", "b"]) {
      const [actor] = await db.insert(users).values({ openId: "hierarchy-" + label + "-" + suffix, passwordHash: syntheticHash, ...expectedActor }).$returningId();
      const session = identity(actor.id);
      await registerLocalAuthSession(session, syntheticHash);
      actors.push({ actorUserId: actor.id, authorization: { expectedActor, session } });
    }
    const [firstActor, secondActor] = actors;
    const organization = await createOrganization({ code: "hier_" + suffix, name: "Synthetic hierarchy", actorUserId: firstActor.actorUserId }, firstActor.authorization);
    const firstInput = { type: "unidade" as const, code: "hier_a_" + suffix, name: "Synthetic A", actorUserId: firstActor.actorUserId };
    const secondInput = { type: "unidade" as const, code: "hier_b_" + suffix, name: "Synthetic B", actorUserId: secondActor.actorUserId };
    const a = await createOrganizationalUnit({ ...firstInput, organizationId: organization.id }, firstActor.authorization);
    const b = await createOrganizationalUnit({ ...secondInput, organizationId: organization.id }, secondActor.authorization);
    const clients: Connection[] = [];
    let gate: ReturnType<typeof pauseAtUserLock> | undefined;
    let first: Promise<PromiseSettledResult<unknown>[]> | undefined, second: Promise<PromiseSettledResult<unknown>[]> | undefined;
    const isOrganizationLock = (query: string) => query.toLowerCase().includes("from `organizations`") && query.toLowerCase().includes("for update");
    try {
      for (let i = 0; i < 2; i++) {
        const client = await createConnection(settings());
        clients.push(client);
        await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query("SET SESSION innodb_lock_wait_timeout = 12");
      }
      const [rows] = await clients[1].query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      gate = pauseAtUserLock(clients[0], isOrganizationLock);
      setDbForTesting(gate.database);
      first = Promise.allSettled([updateOrganizationalUnit({ ...firstInput, unitId: a.id, parentId: b.id }, firstActor.authorization)]);
      await deadline(gate.locked.promise, "organization hierarchy lock");
      setDbForTesting(drizzle({ client: clients[1] }));
      second = Promise.allSettled([updateOrganizationalUnit({ ...secondInput, unitId: b.id, parentId: a.id }, secondActor.authorization)]);
      await observeWaitingUserLock(Number(rows[0].id), isOrganizationLock);
      gate.release.resolve();
      expect((await first)[0].status).toBe("fulfilled");
      const [result] = await second;
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "BAD_REQUEST" });
    } finally {
      gate?.release.resolve();
      await first; await second;
      setDbForTesting(db);
      for (const client of clients) await client.end();
    }
    expect((await db.select().from(organizationalUnits).where(eq(organizationalUnits.id, a.id)))[0].parentId).toBe(b.id);
    expect((await db.select().from(organizationalUnits).where(eq(organizationalUnits.id, b.id)))[0].parentId).toBeNull();
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, "organizational_unit"), eq(auditLogs.action, "update"), eq(auditLogs.actorUserId, secondActor.actorUserId)));
    expect(audits).toHaveLength(0);
  }, 35000);

  it("requires current global administration for account privilege, credential and legacy role mutations", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const adminSnapshot = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const ordinarySnapshot = { role: "user", operationalRole: "operador", teamId: null } as const;
    const [admin] = await db.insert(users).values({ openId: "ua-admin-" + suffix, passwordHash: syntheticHash, ...adminSnapshot }).$returningId();
    const [ordinary] = await db.insert(users).values({ openId: "ua-ordinary-" + suffix, passwordHash: syntheticHash, ...ordinarySnapshot }).$returningId();
    const [target] = await db.insert(users).values({ openId: "ua-target-" + suffix, passwordHash: syntheticHash, ...ordinarySnapshot }).$returningId();
    const [role] = await db.insert(accessRoles).values({ code: "ua-role-" + suffix, name: "Synthetic global role", defaultScope: "global" }).$returningId();
    for (const code of ["users.edit", "users.disable", "roles.assign"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const [resource, action] = code.split(".");
      const permission = existing ?? (await db.insert(accessPermissions).values({ code, resource, action }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    }
    await db.insert(userRoleAssignments).values({ userId: ordinary.id, roleId: role.id, activeUserId: ordinary.id });
    const adminSession = identity(admin.id), ordinarySession = identity(ordinary.id), targetSession = identity(target.id);
    for (const session of [adminSession, ordinarySession, targetSession]) await registerLocalAuthSession(session, syntheticHash);
    const adminAuth = { expectedActor: adminSnapshot, session: adminSession };
    const ordinaryAuth = { expectedActor: ordinarySnapshot, session: ordinarySession };
    const initial = await assignUserRole({ userId: target.id, roleId: role.id, actorUserId: admin.id }, adminAuth);
    expect(await isLocalAuthSessionActive(targetSession)).toBe(false);
    await updateOperationalUser({ userId: target.id, operationalRole: "supervisor", actorUserId: admin.id }, adminAuth);
    await updateUserProfileAccess({ userId: target.id, jobTitle: "Synthetic permitted edit", actorUserId: admin.id }, adminAuth);
    const username = "ua_" + suffix;
    await setUserLocalCredentials({ userId: target.id, username, passwordHash: syntheticHash, actorUserId: admin.id }, adminAuth);
    await setUserRoleAssignmentActive({ assignmentId: initial.id, active: false, actorUserId: admin.id }, adminAuth);
    await setUserRoleAssignmentActive({ assignmentId: initial.id, active: true, actorUserId: admin.id }, adminAuth);
    const beforeUser = (await db.select().from(users).where(eq(users.id, target.id)))[0];
    expect(beforeUser).toMatchObject({ role: "user", operationalRole: "supervisor", username });
    const beforeProfile = await db.select().from(userProfiles).where(eq(userProfiles.userId, target.id));
    const beforeAssignments = await assignments(target.id);
    const deniedEmail = "ua-denied-" + suffix + "@example.invalid";
    const countAudits = async () => (await db.select().from(auditLogs).where(eq(auditLogs.resourceId, target.id))).length;
    const auditBefore = await countAudits();
    const denied = async (actorUserId: number, authorization: { expectedActor: typeof adminSnapshot | typeof ordinarySnapshot; session: ReturnType<typeof identity> }, code: "FORBIDDEN" | "UNAUTHORIZED") => {
      const calls = [
        () => createManualUser({ displayName: "Synthetic denied admin", email: deniedEmail, operationalRole: "administrador", active: true, roleId: role.id, actorUserId }, authorization),
        () => updateOperationalUser({ userId: target.id, operationalRole: "administrador", actorUserId }, authorization),
        () => updateUserProfileAccess({ userId: target.id, active: false, actorUserId }, authorization),
        () => setUserLocalCredentials({ userId: target.id, username: "denied_" + suffix, passwordHash: "never-written", actorUserId }, authorization),
        () => assignUserRole({ userId: target.id, roleId: role.id, actorUserId }, authorization),
        () => setUserRoleAssignmentActive({ assignmentId: initial.id, active: false, actorUserId }, authorization),
      ];
      for (const call of calls) await expect(call()).rejects.toMatchObject({ code });
      expect(await db.select().from(users).where(eq(users.email, deniedEmail))).toHaveLength(0);
      expect((await db.select().from(users).where(eq(users.id, target.id)))[0]).toEqual(beforeUser);
      expect(await db.select().from(userProfiles).where(eq(userProfiles.userId, target.id))).toEqual(beforeProfile);
      expect(await assignments(target.id)).toEqual(beforeAssignments);
      expect(await countAudits()).toBe(auditBefore);
    };
    await denied(ordinary.id, ordinaryAuth, "FORBIDDEN");
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(adminSession.jti)));
    await denied(admin.id, adminAuth, "UNAUTHORIZED");
  }, 35000);

  it("authorizes role and permission catalog creation only for a current super administrator", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const expectedActor = { role: "admin", operationalRole: "administrador", teamId: null } as const;
    const [actor] = await db.insert(users).values({
      openId: "catalog-admin-" + suffix, passwordHash: syntheticHash, ...expectedActor,
    }).$returningId();
    const session = identity(actor.id);
    await registerLocalAuthSession(session, syntheticHash);
    const auth = { actorUserId: actor.id, expectedActor, session };
    const permissionInput = { code: "catalog_" + suffix + ".read", resource: "catalog_" + suffix, action: "read" };
    const permission = await createAccessPermission({ ...permissionInput, ...auth });
    const roleInput = { code: "catalog_" + suffix, name: "Synthetic catalog role", defaultScope: "global" as const, permissionIds: [permission.id] };
    const newRole = await createAccessRole({ ...roleInput, ...auth });
    expect(await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, newRole.id))).toMatchObject([{ permissionId: permission.id }]);
    const auditCount = async () => (await db.select().from(auditLogs)
      .where(and(eq(auditLogs.actorUserId, actor.id), eq(auditLogs.action, "create")))).length;
    expect(await auditCount()).toBe(2);
    const deniedRole = { ...roleInput, code: "denied_" + suffix };
    const deniedPermission = { ...permissionInput, code: "denied_" + suffix + ".read", resource: "denied_" + suffix };
    const denied = async (authorization: typeof auth, code: "UNAUTHORIZED" | "FORBIDDEN") => {
      await expect(createAccessRole({ ...deniedRole, ...authorization })).rejects.toMatchObject({ code });
      await expect(createAccessPermission({ ...deniedPermission, ...authorization })).rejects.toMatchObject({ code });
      expect(await db.select().from(accessRoles).where(eq(accessRoles.code, deniedRole.code))).toHaveLength(0);
      expect(await db.select().from(accessPermissions).where(eq(accessPermissions.code, deniedPermission.code))).toHaveLength(0);
      expect(await auditCount()).toBe(2);
    };
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)));
    await denied(auth, "UNAUTHORIZED");
    const replacement = identity(actor.id);
    await registerLocalAuthSession(replacement, syntheticHash);
    // Simulate a committed administrator demotion after the router read.
    await db.update(users).set({ role: "user", operationalRole: "operador" }).where(eq(users.id, actor.id));
    await denied({ ...auth, session: replacement }, "FORBIDDEN");
  }, 35000);

  it("authorizes vehicle creation against live sessions, grants and the current team scope", async () => {
    const f = await teamMutationFixture("vehicles");
    const [first, second] = f.actors;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const [unit] = await db.insert(organizationalUnits).values({
      organizationId: f.organization.id, type: "unidade", code: "vc-unit-" + suffix, name: "Synthetic vehicle unit",
    }).$returningId();
    const [otherTeam] = await db.insert(teams).values({
      code: "vc-other-" + suffix, name: "Synthetic second team", agency: "CI", organizationId: f.organization.id,
    }).$returningId();
    await db.update(teams).set({ organizationalUnitId: unit.id }).where(eq(teams.id, f.team.id));
    const input = { prefix: "vc-" + suffix, licensePlate: "V" + suffix, type: "CI", ...first };
    const created = await createVehicleForTenant(f.organization.id, input);
    const legacy = await createVehicle({ ...input, prefix: "vc-legacy-" + suffix, licensePlate: "L" + suffix });
    for (const id of [created.id, legacy.id]) {
      expect(await db.select().from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId, id)))
        .toMatchObject([{ vehicleId: id, organizationId: f.organization.id }]);
    }
    const auditCount = async (actorUserId: number) =>
      (await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, "vehicle"), eq(auditLogs.action, "create"), eq(auditLogs.actorUserId, actorUserId)))).length;
    expect(await auditCount(first.actorUserId)).toBe(2);
    const rejected = { ...input, prefix: "vc-denied-" + suffix, licensePlate: "D" + suffix };
    const denied = async (write: () => Promise<unknown>, code: "FORBIDDEN" | "UNAUTHORIZED" = "FORBIDDEN") => {
      await expect(write()).rejects.toMatchObject({ code });
      expect(await db.select().from(vehicles).where(eq(vehicles.prefix, rejected.prefix))).toHaveLength(0);
      expect(await auditCount(first.actorUserId)).toBe(2);
      expect(await auditCount(second.actorUserId)).toBe(0);
    };
    await denied(() => createVehicleForTenant(f.otherOrganization.id, { ...rejected, teamId: undefined }));
    await db.update(userRoleAssignments).set({ teamId: f.team.id }).where(eq(userRoleAssignments.userId, second.actorUserId));
    await denied(() => createVehicleForTenant(f.organization.id, { ...rejected, ...second, teamId: undefined }));
    await denied(() => createVehicle({ ...rejected, ...second, teamId: otherTeam.id }));
    await db.update(userRoleAssignments).set({ teamId: null }).where(eq(userRoleAssignments.userId, second.actorUserId));
    await db.update(teams).set({ active: false }).where(eq(teams.id, f.team.id));
    await denied(() => createVehicleForTenant(f.organization.id, rejected));
    await db.update(teams).set({ active: true }).where(eq(teams.id, f.team.id));
    await db.update(organizationalUnits).set({ active: false }).where(eq(organizationalUnits.id, unit.id));
    await denied(() => createVehicleForTenant(f.organization.id, rejected));
    await db.update(organizationalUnits).set({ active: true }).where(eq(organizationalUnits.id, unit.id));
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(first.session.jti)));
    await denied(() => createVehicleForTenant(f.organization.id, rejected), "UNAUTHORIZED");
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, f.role.id), eq(rolePermissions.permissionId, f.permission.id)));
    await denied(() => createVehicleForTenant(f.organization.id, { ...rejected, ...second }));
  }, 35000);

  it("creates teams only within the current authorized organization and active unit, with no denied audit", async () => {
    const f = await teamMutationFixture();
    const [unit] = await db.insert(organizationalUnits).values({
      organizationId: f.organization.id, type: "unidade", code: "tw-unit-" + randomUUID().slice(0, 12), name: "Synthetic authorized unit",
    }).$returningId();
    const [foreignUnit] = await db.insert(organizationalUnits).values({
      organizationId: f.otherOrganization.id, type: "unidade", code: "tw-other-unit-" + randomUUID().slice(0, 12), name: "Synthetic foreign unit",
    }).$returningId();
    const [first, second] = f.actors;
    const input = { code: "tw-create-" + randomUUID().slice(0, 12), name: "Synthetic team creation", agency: "CI", organizationalUnitId: unit.id };
    const auditCount = async (actorUserId: number) =>
      (await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, "team"), eq(auditLogs.action, "create"), eq(auditLogs.actorUserId, actorUserId)))).length;
    const created = await createTeamForTenant(f.organization.id, { ...input, ...first });
    const [row] = await db.select().from(teams).where(eq(teams.id, created.id));
    expect(row.organizationId).toBe(f.organization.id);
    expect(row.organizationalUnitId).toBe(unit.id);
    expect(await auditCount(first.actorUserId)).toBe(1);

    const deniedInput = { ...input, code: "tw-denied-" + randomUUID().slice(0, 12) };
    const denied = async (action: () => Promise<unknown>, code: "FORBIDDEN" | "UNAUTHORIZED" = "FORBIDDEN") => {
      await expect(action()).rejects.toMatchObject({ code });
      expect(await db.select().from(teams).where(eq(teams.code, deniedInput.code))).toHaveLength(0);
      expect(await auditCount(first.actorUserId)).toBe(1);
      expect(await auditCount(second.actorUserId)).toBe(0);
    };
    await denied(() => createTeamForTenant(f.otherOrganization.id, { ...deniedInput, ...first, organizationalUnitId: foreignUnit.id }));
    await denied(() => createTeamForTenant(f.organization.id, { ...deniedInput, ...first, organizationalUnitId: foreignUnit.id }));
    await db.update(organizationalUnits).set({ active: false }).where(eq(organizationalUnits.id, unit.id));
    await denied(() => createTeamForTenant(f.organization.id, { ...deniedInput, ...first }));
    await db.update(organizationalUnits).set({ active: true }).where(eq(organizationalUnits.id, unit.id));
    await db.update(userRoleAssignments).set({ teamId: f.team.id }).where(eq(userRoleAssignments.userId, second.actorUserId));
    await denied(() => createTeamForTenant(f.organization.id, { ...deniedInput, ...second }));
    await db.update(userRoleAssignments).set({ teamId: null }).where(eq(userRoleAssignments.userId, second.actorUserId));
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(first.session.jti)));
    await denied(() => createTeamForTenant(f.organization.id, { ...deniedInput, ...first }), "UNAUTHORIZED");
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, f.role.id), eq(rolePermissions.permissionId, f.permission.id)));
    await denied(() => createTeamForTenant(f.organization.id, { ...deniedInput, ...second }));
  }, 35000);

  it("denies team status and shift writes after tenant transfer, session revocation or grant removal", async () => {
    const f = await teamMutationFixture();
    const mutation = f.actors[0];
    await updateTeamStatus({ ...mutation, status: "pausada" });
    await updateTeamShift({ ...mutation, action: "start" });
    const before = (await db.select().from(teams).where(eq(teams.id, f.team.id)))[0];
    const audits = () => db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, "team"), eq(auditLogs.resourceId, f.team.id)));
    const unchanged = async () => {
      const [row] = await db.select().from(teams).where(eq(teams.id, f.team.id));
      expect(row.status).toBe(before.status);
      expect(row.shiftStartedAt).toEqual(before.shiftStartedAt);
      expect(row.shiftEndsAt).toEqual(before.shiftEndsAt);
      expect(await audits()).toHaveLength(2);
    };
    const denied = async (candidate: typeof mutation, code: "UNAUTHORIZED" | "FORBIDDEN") => {
      await expect(updateTeamStatus({ ...candidate, status: "indisponivel" })).rejects.toMatchObject({ code });
      await expect(updateTeamShift({ ...candidate, action: "end" })).rejects.toMatchObject({ code });
      await unchanged();
    };
    // Simulate a change committed after the router captured its authorization.
    await db.update(teams).set({ organizationId: f.otherOrganization.id }).where(eq(teams.id, f.team.id));
    await denied(mutation, "FORBIDDEN");
    await db.update(teams).set({ organizationId: f.organization.id }).where(eq(teams.id, f.team.id));
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(mutation.session.jti)));
    await denied(mutation, "UNAUTHORIZED");
    // An unrevoked session must still fail when its current RBAC grant is lost.
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, f.role.id), eq(rolePermissions.permissionId, f.permission.id)));
    await denied(f.actors[1], "FORBIDDEN");
  }, 35000);

  it("serializes concurrent team status and shift changes, auditing the committed predecessor only", async () => {
    const f = await teamMutationFixture();
    const {team} = f;
    const clients: Connection[] = [];
    const isTeamRead = (query: string) => query.toLowerCase().includes("from `teams`");
    const isTeamLock = (query: string) => isTeamRead(query) && query.toLowerCase().includes("for update");
    // Separate actors prevent the user lock from hiding the team-lock race.
    const [firstMutation, secondMutation] = f.actors;
    let gate: ReturnType<typeof pauseAtUserLock> | undefined;
    let first: Promise<PromiseSettledResult<unknown>[]> | undefined;
    let second: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      for (let i = 0; i < 2; i++) {
        const client = await createConnection(settings());
        clients.push(client);
        await client.query("SET SESSION time_zone = '+00:00'");
        await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query("SET SESSION innodb_lock_wait_timeout = 12");
      }
      const [rows] = await clients[1].query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      const contenderId = Number(rows[0].id);
      for (const kind of ["status", "shift"] as const) {
        // Pause after the first real team SELECT, irrespective of whether it
        // acquired the required lock. Before the fix, the contender can
        // complete on the same stale snapshot instead of waiting.
        gate = pauseAtUserLock(clients[0], isTeamRead);
        setDbForTesting(gate.database);
        first = Promise.allSettled([kind === "status"
          ? updateTeamStatus({ ...firstMutation, status: "pausada" })
          : updateTeamShift({ ...firstMutation, action: "start" })]);
        await deadline(gate.locked.promise, "team predecessor read");
        setDbForTesting(drizzle({ client: clients[1] }));
        second = Promise.allSettled([kind === "status"
          ? updateTeamStatus({ ...secondMutation, status: "indisponivel" })
          : updateTeamShift({ ...secondMutation, action: "start" })]);
        await observeWaitingUserLock(contenderId, isTeamLock);
        gate.release.resolve();
        const [firstResult] = await first;
        const [secondResult] = await second;
        expect(firstResult.status).toBe("fulfilled");
        if (kind === "status") {
          expect(secondResult.status).toBe("fulfilled");
          expect((await db.select().from(teams).where(eq(teams.id, team.id)))[0].status).toBe("indisponivel");
          const audits = await db.select().from(auditLogs).where(and(
            eq(auditLogs.resourceType, "team"), eq(auditLogs.resourceId, team.id), eq(auditLogs.action, "status_updated"),
          ));
          expect(audits).toHaveLength(2);
          expect(audits.find(row => (row.afterData as {status?: string})?.status === "indisponivel")?.beforeData).toEqual({ status: "pausada" });
        } else {
          expect(secondResult.status).toBe("rejected");
          if (secondResult.status === "rejected") expect(String(secondResult.reason)).toContain("já está em andamento");
          const audits = await db.select().from(auditLogs).where(and(
            eq(auditLogs.resourceType, "team"), eq(auditLogs.resourceId, team.id), eq(auditLogs.action, "shift_started"),
          ));
          expect(audits).toHaveLength(1);
        }
      }
    } finally {
      gate?.release.resolve();
      await first;
      await second;
      setDbForTesting(db);
      for (const client of clients) await client.end();
      await db.delete(auditLogs).where(and(eq(auditLogs.resourceType, "team"), eq(auditLogs.resourceId, team.id)));
      for (const actor of f.actors) await db.delete(users).where(eq(users.id, actor.actorUserId));
      await db.delete(accessRoles).where(eq(accessRoles.id, f.role.id));
      await db.delete(teams).where(eq(teams.id, team.id));
      await db.delete(organizations).where(eq(organizations.id, f.organization.id));
      await db.delete(organizations).where(eq(organizations.id, f.otherOrganization.id));
    }
  }, 35000);

  it("S03c.2b.2b.3c: enforces opt-in delegation on real HTTP mutations across processes", async () => {
    await delegatedHttpCase();
  }, 90000);

  it("S03c.2b.2b.3a: denies candidate delegation after concurrent actor profile replacement commits", async () => {
    await delegatedConcurrencyCase("actor_replacement");
  }, 35000);

  it("S03c.2b.2b.3a: serializes candidate delegation before actor profile replacement", async () => {
    await delegatedConcurrencyCase("delegation");
  }, 35000);


  it("S03c.2b.2b.3b.2: denies delegation after concurrent removal of actor catalog permission", async () => {
    await delegatedConcurrencyCase("actor_replacement", "catalog");
  }, 35000);

  it("S03c.2b.2b.3b.2: serializes delegation before actor catalog permission removal", async () => {
    await delegatedConcurrencyCase("delegation", "catalog");
  }, 35000);

  it("S03c.2b.2b.3b.2: rejects requested team grant after concurrent team deactivation", async () => {
    await delegatedConcurrencyCase("actor_replacement", "team");
  }, 35000);

  it("S03c.2b.2a: reviews authoritative delegation scopes and session state without writes", async () => {
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [orgA] = await db.insert(organizations).values({ code: "del-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "del-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [existingAdmin] = await db.select().from(accessRoles).where(eq(accessRoles.code, "administrador")).limit(1);
    // No role catalogue is provisioned by the empty-schema migrations.
    expect(existingAdmin).toBeUndefined();
    const [adminRole] = await db.insert(accessRoles).values({
      code: "administrador", name: "Synthetic organization administrator", defaultScope: "organizacao",
    }).$returningId();
    const [operatorRole] = await db.insert(accessRoles).values({
      code: "del-operator-" + suffix, name: "Synthetic operator", defaultScope: "organizacao",
    }).$returningId();
    try {
      for (const code of ["roles.assign", "occurrences.view"]) {
        const [existing] = await db.select({ id: accessPermissions.id })
          .from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
        const permission = existing ?? (await db.insert(accessPermissions).values({
          code, resource: code.split(".")[0], action: code.split(".")[1],
        }).$returningId())[0];
        await db.insert(rolePermissions).values({ roleId: adminRole.id, permissionId: permission.id });
        if (code === "occurrences.view")
          await db.insert(rolePermissions).values({ roleId: operatorRole.id, permissionId: permission.id });
      }
      const actorGrant = await assignUserRole({ userId: f.other.id, roleId: adminRole.id,
        organizationId: orgA.id, actorUserId: f.target.id });
      const targetGrant = await assignUserRole({ userId: f.target.id, roleId: operatorRole.id,
        organizationId: orgA.id, actorUserId: f.other.id });
      const actorSession = identity(f.other.id);
      const targetSession = identity(f.target.id);
      await registerLocalAuthSession(actorSession, syntheticHash);
      await registerLocalAuthSession(targetSession, syntheticHash);
      const [historical] = await db.insert(userRoleAssignments).values({
        userId: f.target.id, roleId: operatorRole.id, organizationId: orgA.id,
        active: false, activeUserId: null,
      }).$returningId();
      const request = { identity: actorSession, targetUserId: f.target.id, operation: "assign" as const,
        roleId: operatorRole.id, scope: { organizationId: orgA.id } };
      const before = await assignments(f.target.id);
      const actorBefore = await assignments(f.other.id);
      const logsBefore = await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id));
      expect(await reviewAdministrativeDelegation(db, request)).toBe("allow_organization_review");
      expect(await reviewAdministrativeDelegation(db, { ...request, scope: { organizationId: orgB.id } })).toBe("deny_scope");
      expect(await reviewAdministrativeDelegation(db, { ...request, scope: { organizationId: 0 } })).toBe("deny_scope");
      expect(await reviewAdministrativeDelegation(db, { ...request, roleId: adminRole.id })).toBe("deny_permission");
      expect(await reviewAdministrativeDelegation(db, { ...request, operation: "reactivate", assignmentId: historical.id })).toBe("allow_organization_review");
      expect(await reviewAdministrativeDelegation(db, { ...request, operation: "deactivate", assignmentId: targetGrant.id })).toBe("allow_organization_review");
      expect(await reviewAdministrativeDelegation(db, { ...request, operation: "deactivate", assignmentId: actorGrant.id })).toBe("deny_target");
      expect(await reviewAdministrativeDelegation(db, { ...request, operation: "reactivate", assignmentId: targetGrant.id })).toBe("deny_scope");
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await assignments(f.other.id)).toEqual(actorBefore);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(logsBefore);
      expect(await isLocalAuthSessionActive(actorSession)).toBe(true);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      await db.update(localAuthSessions).set({ revokedAt: new Date() })
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(actorSession.jti)));
      expect(await reviewAdministrativeDelegation(db, request)).toBe("deny_actor");
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      expect(await assignments(f.target.id)).toEqual(before);

      // S03c.2b.2b: exercise the candidate write entry point with the
      // same authoritative fixtures; never enable it on an HTTP route.
      const delegated = { userId: f.target.id, roleId: operatorRole.id,
        organizationId: orgA.id, actorUserId: f.other.id };
      await expect(assignUserRoleWithDelegation(delegated, actorSession))
        .rejects.toThrow("Delegação administrativa não autorizada");
      const renewedActor = identity(f.other.id);
      await registerLocalAuthSession(renewedActor, syntheticHash);
      await expect(assignUserRoleWithDelegation({ ...delegated, actorUserId: f.target.id }, renewedActor))
        .rejects.toThrow("Delegação administrativa não autorizada");
      await expect(assignUserRoleWithDelegation({ ...delegated, organizationId: orgB.id }, renewedActor))
        .rejects.toThrow("Delegação administrativa não autorizada");
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      expect(await isLocalAuthSessionActive(renewedActor)).toBe(true);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(logsBefore);

      // A proposed expiry can elapse while a real role-row read is held.
      // Keep the session and grants otherwise valid; no expired assignment
      // may be created using the review's earlier timestamp.
      const waitingClient = await createConnection(settings());
      const waitingGate = pauseAtUserLock(waitingClient, query =>
        query.toLowerCase().includes("from `access_roles`") && query.toLowerCase().includes("for update"));
      let waiting: Promise<PromiseSettledResult<unknown>[]> | undefined;
      try {
        setDbForTesting(waitingGate.database);
        const expiresAt = new Date(Date.now() + 2500);
        waiting = Promise.allSettled([assignUserRoleWithDelegation({ ...delegated, expiresAt }, renewedActor)]);
        await deadline(waitingGate.locked.promise, "delegation role read");
        await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now() + 25)));
        waitingGate.release.resolve();
        const [outcome] = await waiting;
        expect(outcome.status).toBe("rejected");
        if (outcome.status === "rejected") expect(outcome.reason).toMatchObject({ name: "AdministrativeDelegationDenied" });
      } finally {
        waitingGate.release.resolve();
        await waiting;
        setDbForTesting(db);
        await waitingClient.end();
      }
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(logsBefore);

      // Force the final audit write to fail only for the newly inserted
      // assignment in the disposable schema. The mutation must roll back.
      expect(Number.isSafeInteger(historical.id)).toBe(true);
      await connection!.query(
        `ALTER TABLE audit_logs ADD CONSTRAINT r004_delegation_audit CHECK (resource_type <> 'user_role_assignment' OR action <> 'profile_replaced' OR resource_id <= ${historical.id})`
      );
      try {
        const result = await Promise.allSettled([assignUserRoleWithDelegation(delegated, renewedActor)]);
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
        await connection!.query("ALTER TABLE audit_logs DROP CHECK r004_delegation_audit");
      }
      expect(await assignments(f.target.id)).toEqual(before);
      expect(await isLocalAuthSessionActive(targetSession)).toBe(true);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(logsBefore);

      const replacement = await assignUserRoleWithDelegation(delegated, renewedActor);
      const finalRows = await assignments(f.target.id);
      expect(finalRows.filter(row => row.active).map(row => row.id)).toEqual([replacement.id]);
      expect(finalRows.find(row => row.id === targetGrant.id)).toMatchObject({ active: false, activeUserId: null });
      expect(finalRows.find(row => row.id === replacement.id)).toMatchObject({
        roleId: operatorRole.id, organizationId: orgA.id, active: true, activeUserId: f.target.id,
      });
      expect(await isLocalAuthSessionActive(targetSession)).toBe(false);
      expect(await isLocalAuthSessionActive(renewedActor)).toBe(true);
      expect(await assignments(f.other.id)).toEqual(actorBefore);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toHaveLength(logsBefore.length + 1);

      // S03c.2b.2b.2: lifecycle operations use the same locked review.
      const lifecycle = { assignmentId: historical.id, active: true,
        actorUserId: f.other.id, targetUserId: f.target.id };
      const beforeLifecycle = await assignments(f.target.id);
      const lifecycleSession = identity(f.target.id);
      await registerLocalAuthSession(lifecycleSession, syntheticHash);
      const lifecycleLogs = await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id));
      await expect(setUserRoleAssignmentActiveWithDelegation(lifecycle, actorSession))
        .rejects.toThrow("Delegação administrativa não autorizada");
      await expect(setUserRoleAssignmentActiveWithDelegation({ ...lifecycle, assignmentId: actorGrant.id, active: false }, renewedActor))
        .rejects.toThrow("Delegação administrativa não autorizada");
      await expect(setUserRoleAssignmentActiveWithDelegation({ ...lifecycle, assignmentId: replacement.id }, renewedActor))
        .rejects.toThrow("Delegação administrativa não autorizada");
      expect(await assignments(f.target.id)).toEqual(beforeLifecycle);
      expect(await isLocalAuthSessionActive(lifecycleSession)).toBe(true);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(lifecycleLogs);

      await setUserRoleAssignmentActiveWithDelegation(lifecycle, renewedActor);
      const afterActivation = await assignments(f.target.id);
      expect(afterActivation.filter(row => row.active).map(row => row.id)).toEqual([historical.id]);
      expect(afterActivation.find(row => row.id === replacement.id)).toMatchObject({ active: false, activeUserId: null });
      expect(afterActivation.find(row => row.id === historical.id)).toMatchObject({ active: true, activeUserId: f.target.id });
      expect(await isLocalAuthSessionActive(lifecycleSession)).toBe(false);
      expect(await isLocalAuthSessionActive(renewedActor)).toBe(true);

      const deactivationSession = identity(f.target.id);
      await registerLocalAuthSession(deactivationSession, syntheticHash);
      const beforeDeactivationLogs = await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id));
      // A final audit failure must leave the active profile and session intact.
      expect(Number.isSafeInteger(historical.id)).toBe(true);
      await connection!.query(
        `ALTER TABLE audit_logs ADD CONSTRAINT r004_lifecycle_audit CHECK (resource_type <> 'user_role_assignment' OR action <> 'deactivate' OR resource_id <> ${historical.id})`
      );
      try {
        const result = await Promise.allSettled([setUserRoleAssignmentActiveWithDelegation({ ...lifecycle, active: false }, renewedActor)]);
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
        await connection!.query("ALTER TABLE audit_logs DROP CHECK r004_lifecycle_audit");
      }
      expect(await assignments(f.target.id)).toEqual(afterActivation);
      expect(await isLocalAuthSessionActive(deactivationSession)).toBe(true);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toEqual(beforeDeactivationLogs);

      await setUserRoleAssignmentActiveWithDelegation({ ...lifecycle, active: false }, renewedActor);
      const afterDeactivation = await assignments(f.target.id);
      expect(afterDeactivation.filter(row => row.active)).toHaveLength(0);
      expect(afterDeactivation.find(row => row.id === historical.id)).toMatchObject({ active: false, activeUserId: null });
      expect(await isLocalAuthSessionActive(deactivationSession)).toBe(false);
      expect(await isLocalAuthSessionActive(renewedActor)).toBe(true);
      expect(await assignments(f.other.id)).toEqual(actorBefore);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id))).toHaveLength(lifecycleLogs.length + 2);
      // Without a current scoped grant the candidate requires global review.
      await expect(setUserRoleAssignmentActiveWithDelegation(lifecycle, renewedActor))
        .rejects.toThrow("Delegação administrativa não autorizada");
      expect(await assignments(f.target.id)).toEqual(afterDeactivation);
    } finally {
      // Remove the synthetic fixed-code role so other cases cannot inherit it.
      await db.delete(accessRoles).where(eq(accessRoles.id, adminRole.id));
    }
  }, 30000);


  it("S03c.2a: shared role catalog requires super administrator and existing permission", async () => {
    const { rootRouter } = await import("./rootRouter");
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [org] = await db.insert(organizations).values({
      code: "catalog-" + suffix, name: "Synthetic organization",
    }).$returningId();
    const [scopedRole] = await db.insert(accessRoles).values({
      code: "catalog-admin-" + suffix, name: "Synthetic organization administrator",
      defaultScope: "organizacao",
    }).$returningId();
    for (const code of ["roles.create", "roles.edit"]) {
      const [existing] = await db.select({ id: accessPermissions.id })
        .from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: "roles", action: code.split(".")[1],
      }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId: scopedRole.id, permissionId: permission.id });
    }
    await assignUserRole({ userId: f.target.id, roleId: scopedRole.id,
      organizationId: org.id, actorUserId: f.other.id });
    await db.update(users).set({ role: "admin", operationalRole: "administrador" })
      .where(eq(users.id, f.other.id));
    const [scopedUser] = await db.select().from(users).where(eq(users.id, f.target.id));
    const [globalUser] = await db.select().from(users).where(eq(users.id, f.other.id));
    const context = (user: typeof scopedUser, token?: string) => ({
      user, req: { headers: token?{cookie:COOKIE_NAME+"="+token}:{} } as import("./_core/context").TrpcContext["req"],
      res: {} as import("./_core/context").TrpcContext["res"],
    });
    const scoped = rootRouter.createCaller(context(scopedUser));
    const globalToken=await createLocalSessionToken(f.other.id,syntheticHash);
    const global = rootRouter.createCaller(context(globalUser,globalToken));
    const roleInput = { code: "catalog_" + suffix, name: "Synthetic custom profile",
      defaultScope: "organizacao" as const, permissionIds: [] };
    const permissionInput = { code: "catalog_" + suffix + ".view",
      resource: "catalog_" + suffix, action: "view" };
    const auditBefore = await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.target.id));
    await expect(scoped.access.createPermission(permissionInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(scoped.access.createRole(roleInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(scoped.access.updateRole({ roleId: scopedRole.id, name: "Changed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(accessRoles).where(eq(accessRoles.code, roleInput.code))).toHaveLength(0);
    expect(await db.select().from(accessPermissions).where(eq(accessPermissions.code, permissionInput.code))).toHaveLength(0);
    const [unchanged] = await db.select().from(accessRoles).where(eq(accessRoles.id, scopedRole.id));
    expect(unchanged.name).toBe("Synthetic organization administrator");
    expect(await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.target.id))).toEqual(auditBefore);
    const permission = await global.access.createPermission(permissionInput);
    const role = await global.access.createRole({ ...roleInput, permissionIds: [permission.id] });
    await expect(rootRouter.createCaller(context(globalUser)).access.updateRole({roleId:role.id,name:"No cookie"}))
      .rejects.toThrow("Sessão de operação inválida");
    expect(await global.access.updateRole({ roleId: role.id, name: "Updated synthetic profile" }))
      .toEqual({ success: true });
    const [saved] = await db.select().from(accessRoles).where(eq(accessRoles.id, role.id));
    expect(saved.name).toBe("Updated synthetic profile");
    // Global status alone does not replace the pre-existing permission gate.
    await db.insert(userRoleAssignments).values({
      userId: f.other.id, roleId: f.newRole.id, active: true, activeUserId: f.other.id,
    });
    await expect(global.access.updateRole({ roleId: role.id, name: "Denied" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    const [stillSaved] = await db.select().from(accessRoles).where(eq(accessRoles.id, role.id));
    expect(stillSaved.name).toBe("Updated synthetic profile");
  }, 30000);


  it("S03c.1: validates initial role scope before provisioning user, profile or audit", async () => {
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [orgA] = await db.insert(organizations).values({ code: "pro-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "pro-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [unit] = await db.insert(organizationalUnits).values({
      organizationId: orgA.id, type: "unidade", code: "pro-unit-" + suffix, name: "Synthetic unit",
    }).$returningId();
    const [team] = await db.insert(teams).values({
      code: "pro-" + suffix, name: "Synthetic team", agency: "CI",
      organizationId: orgA.id, organizationalUnitId: unit.id,
    }).$returningId();
    const [role] = await db.insert(accessRoles).values({
      code: "pro-role-" + suffix, name: "Synthetic profile", defaultScope: "equipe",
    }).$returningId();
    const email = "s03c-" + suffix + "@example.invalid";
    const input = {
      displayName: "Synthetic pre-registration", email, operationalRole: "agente" as const,
      active: true, teamId: team.id, roleTeamId: team.id,
      roleId: role.id, actorUserId: f.other.id,
    };
    const counts = async () => {
      const [u, p, a, logs] = await Promise.all([
        db.select().from(users).where(eq(users.email, email)),
        db.select().from(userProfiles).where(eq(userProfiles.displayName, input.displayName)),
        db.select().from(userRoleAssignments).where(eq(userRoleAssignments.roleId, role.id)),
        db.select().from(auditLogs).where(eq(auditLogs.actorUserId, f.other.id)),
      ]);
      return [u.length, p.length, a.length, logs.length];
    };
    const before = await counts();
    await expect(createManualUser({ ...input, organizationId: orgB.id, organizationalUnitId: unit.id }))
      .rejects.toThrow("unidade do perfil");
    await expect(createManualUser({ ...input, organizationId: orgB.id }))
      .rejects.toThrow("equipe do perfil");
    expect(await counts()).toEqual(before);
    const created = await createManualUser({ ...input, organizationId: orgA.id, organizationalUnitId: unit.id });
    const [savedUser] = await db.select().from(users).where(eq(users.id, created.id));
    expect(savedUser).toMatchObject({ email, teamId: team.id, role: "user", loginMethod: "preprovisioned" });
    const [savedProfile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, created.id));
    expect(savedProfile).toMatchObject({ displayName: input.displayName });
    const [assignment] = await assignments(created.id);
    expect(assignment).toMatchObject({
      roleId: role.id, organizationId: orgA.id, organizationalUnitId: unit.id,
      teamId: team.id, active: true, activeUserId: created.id,
    });
    expect(await counts()).toEqual([before[0] + 1, before[1] + 1, before[2] + 1, before[3] + 2]);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
  }, 30000);


  it("S03b: classifies current incident and vehicle relationships in a read-only snapshot", async () => {
    const before = await readOperationalScopeInventory(db);
    expect(before.complete).toBe(true);
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const [orgA] = await db.insert(organizations).values({ code: "op-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "op-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [team] = await db.insert(teams).values({
      code: "op-" + suffix, name: "Synthetic team", agency: "CI", organizationId: orgA.id,
    }).$returningId();
    const [v1, v2, v3] = await db.insert(vehicles).values([
      { prefix: "op1-" + suffix, licensePlate: "A" + suffix, type: "CI", teamId: team.id },
      { prefix: "op2-" + suffix, licensePlate: "B" + suffix, type: "CI", teamId: team.id },
      { prefix: "op3-" + suffix, licensePlate: "C" + suffix, type: "CI" },
    ]).$returningId();
    await db.insert(vehicleTenantScopes).values([
      { vehicleId: v1.id, organizationId: orgA.id },
      { vehicleId: v2.id, organizationId: orgB.id },
    ]);
    const common = {
      category: "Synthetic", description: "Synthetic only", address: "Synthetic address",
      latitude: "-27.0000000", longitude: "-48.0000000", createdByUserId: f.target.id,
    };
    const [i1, i2, i3, i4, i5] = await db.insert(incidents).values([
      { ...common, code: "op1-" + suffix, assignedTeamId: team.id, assignedVehicleId: v1.id },
      { ...common, code: "op2-" + suffix, assignedTeamId: team.id },
      { ...common, code: "op3-" + suffix, assignedVehicleId: v2.id },
      { ...common, code: "op4-" + suffix },
      { ...common, code: "op5-" + suffix, assignedVehicleId: v3.id },
    ]).$returningId();
    await db.insert(incidentTenantScopes).values([
      { incidentId: i1.id, organizationId: orgA.id },
      { incidentId: i2.id, organizationId: orgB.id },
      { incidentId: i3.id, organizationId: orgA.id },
      { incidentId: i5.id, organizationId: orgA.id },
    ]);
    const snapshot = async () => [
      await db.select().from(incidents).where(eq(incidents.id, i1.id)),
      await db.select().from(incidents).where(eq(incidents.id, i4.id)),
      await db.select().from(vehicles).where(eq(vehicles.id, v2.id)),
      await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, i2.id)),
      await db.select().from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId, v3.id)),
    ];
    const original = await snapshot();
    const report = await readOperationalScopeInventory(db);
    expect(report.complete).toBe(true);
    expect(report.incidents.scanned).toBe(before.incidents.scanned + 5);
    expect(report.vehicles.scanned).toBe(before.vehicles.scanned + 3);
    for (const reason of ["consistent", "team_organization_mismatch", "vehicle_organization_mismatch",
      "missing_tenant_scope", "vehicle_without_tenant_scope"] as const)
      expect(report.incidents.counts[reason]).toBe(before.incidents.counts[reason] + 1);
    for (const reason of ["consistent", "team_organization_mismatch", "missing_tenant_scope"] as const)
      expect(report.vehicles.counts[reason]).toBe(before.vehicles.counts[reason] + 1);
    const limited = await readOperationalScopeInventory(db, 1);
    expect(limited).toMatchObject({ complete: false, incidents: { scanned: 1, complete: false }, vehicles: { scanned: 1, complete: false } });
    const exact = await readOperationalScopeInventory(db, Math.max(report.incidents.scanned, report.vehicles.scanned));
    expect(exact).toEqual(report);
    await expect(readOperationalScopeInventory(db, 0)).rejects.toThrow("Limite");
    expect(await snapshot()).toEqual(original);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(true);
  }, 30000);


  it("S03a: inventories historical role relationships without mutating grants or sessions", async () => {
    const baseline = await readRoleScopeInventory(db);
    expect(baseline.complete).toBe(true);
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [orgA] = await db.insert(organizations).values({ code: "s03-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "s03-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [team] = await db.insert(teams).values({
      code: "s03-" + suffix, name: "Synthetic team", agency: "CI", organizationId: orgA.id,
    }).$returningId();
    const [role] = await db.insert(accessRoles).values({
      code: "s03-scope-" + suffix, name: "Synthetic team role", defaultScope: "equipe",
    }).$returningId();
    // Direct synthetic fixtures model data predating the S02.4b write guard.
    await db.insert(userRoleAssignments).values([
      { userId: f.target.id, roleId: role.id, organizationId: orgA.id, teamId: team.id, active: false, activeUserId: null },
      { userId: f.target.id, roleId: role.id, organizationId: orgB.id, teamId: team.id, active: false, activeUserId: null },
      { userId: f.other.id, roleId: role.id, organizationId: orgB.id, teamId: team.id, active: true, activeUserId: f.other.id },
    ]);
    const beforeTarget = await assignments(f.target.id);
    const beforeOther = await assignments(f.other.id);
    const report = await readRoleScopeInventory(db);
    expect(report.complete).toBe(true);
    expect(report.scanned).toBe(baseline.scanned + 4);
    expect(report.active.consistent).toBe(baseline.active.consistent + 1);
    expect(report.active.team_organization_mismatch).toBe(baseline.active.team_organization_mismatch + 1);
    expect(report.inactive.consistent).toBe(baseline.inactive.consistent + 1);
    expect(report.inactive.team_organization_mismatch).toBe(baseline.inactive.team_organization_mismatch + 1);
    expect(Object.keys(report).sort()).toEqual(["active", "complete", "inactive", "scanned"]);
    expect((await readRoleScopeInventory(db, 1))).toMatchObject({ scanned: 1, complete: false });
    expect((await readRoleScopeInventory(db, report.scanned))).toMatchObject({ scanned: report.scanned, complete: true });
    await expect(readRoleScopeInventory(db, 10001)).rejects.toThrow("Limite");
    expect(await assignments(f.target.id)).toEqual(beforeTarget);
    expect(await assignments(f.other.id)).toEqual(beforeOther);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(true);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
  }, 30000);



  it("S02.4b: rejects inconsistent scope grants and reactivation without revoking the valid session", async () => {
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const [a] = await db.insert(organizations).values({ code: "rbac-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [b] = await db.insert(organizations).values({ code: "rbac-b-" + suffix, name: "Synthetic B" }).$returningId();
    const [unit] = await db.insert(organizationalUnits).values({
      organizationId: a.id, type: "unidade", code: "unit-" + suffix, name: "Synthetic unit",
    }).$returningId();
    const [team] = await db.insert(teams).values({
      organizationId: a.id, organizationalUnitId: unit.id, code: "rbac-" + suffix,
      name: "Synthetic team", agency: "CI",
    }).$returningId();
    const [role] = await db.insert(accessRoles).values({
      code: "scope-" + suffix, name: "Synthetic scoped role", defaultScope: "equipe",
    }).$returningId();
    const input = { userId: f.target.id, roleId: role.id, actorUserId: f.other.id, teamId: team.id };
    const before = await assignments(f.target.id);
    const audits = await auditCount(f.other.id);
    await expect(assignUserRole({ ...input, organizationId: b.id, organizationalUnitId: unit.id })).rejects.toThrow("unidade do perfil");
    await expect(assignUserRole({ ...input, organizationId: b.id })).rejects.toThrow("equipe do perfil");
    expect(await assignments(f.target.id)).toEqual(before);
    expect(await auditCount(f.other.id)).toBe(audits);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(true);
    // Direct fixture insertion simulates a malformed inactive historical grant.
    const [historical] = await db.insert(userRoleAssignments).values({
      userId: f.target.id, roleId: role.id, organizationId: b.id, teamId: team.id,
      active: false, activeUserId: null, assignedByUserId: f.other.id,
    }).$returningId();
    const beforeToggle = await assignments(f.target.id);
    await expect(setUserRoleAssignmentActive({ assignmentId: historical.id, active: true, actorUserId: f.other.id }))
      .rejects.toThrow("equipe do perfil");
    expect(await assignments(f.target.id)).toEqual(beforeToggle);
    expect(await isLocalAuthSessionActive(f.secondSession)).toBe(true);
    const valid = await assignUserRole({ ...input, organizationId: a.id, organizationalUnitId: unit.id });
    expect((await assignments(f.target.id)).filter(row => row.active)).toMatchObject([
      { id: valid.id, organizationId: a.id, organizationalUnitId: unit.id, teamId: team.id },
    ]);
    expect(await isLocalAuthSessionActive(f.oldSession)).toBe(false);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
  }, 30000);



  it("S02.3a: migration 0026 preserves upload reservation history and unique storage keys", async () => {
    const f = await fixture();
    const incident = await createIncident({
      actorUserId: f.target.id, session: f.oldSession,
      category: "Synthetic recovery", priority: "media", origin: "central",
      description: "Synthetic migration test", address: "Synthetic address",
      latitude: -27, longitude: -48,
    });
    const attemptId = randomUUID();
    const key = "incident-evidence/" + incident.id + "/" + f.target.id + "/" + attemptId + "-synthetic.pdf";
    const reservation = { attemptId, storageKey: key, incidentId: incident.id, actorUserId: f.target.id, teamId: 0 };
    await db.insert(incidentEvidenceUploadAttempts).values(reservation);
    const readReservation = async () => (await db.select().from(incidentEvidenceUploadAttempts)
      .where(eq(incidentEvidenceUploadAttempts.attemptId, attemptId)))[0];
    expect(await readReservation()).toMatchObject({ state: "reserved", evidenceId: null });
    await expect(db.insert(incidentEvidenceUploadAttempts).values({ ...reservation, attemptId: randomUUID() })).rejects.toThrow();
    expect(await db.select().from(incidentEvidenceUploadAttempts)
      .where(eq(incidentEvidenceUploadAttempts.storageKey, key))).toHaveLength(1);
    const stale = new Date(Math.floor(Date.now() / 1000) * 1000 - 16 * 60_000);
    await db.update(incidentEvidenceUploadAttempts).set({ updatedAt: stale })
      .where(eq(incidentEvidenceUploadAttempts.attemptId, attemptId));
    const row = await readReservation();
    expect(evidenceRecoveryReason({ state: row.state, updatedAt: row.updatedAt, hasEvidenceReference: false, now: new Date() }))
      .toBe("stale_upload_reservation");
    await permanentlyDeleteIncident({ incidentId: incident.id, actorUserId: f.target.id,
      session: f.oldSession, reason: "Synthetic migration test" });
    expect(await db.select().from(incidents).where(eq(incidents.id, incident.id))).toHaveLength(0);
    // Operational deletion preserves the ledger and marks it for manual review.
    expect(await readReservation()).toMatchObject({ attemptId, incidentId: incident.id, state: "cleanup_required" });
  }, 30_000);



  it("S02: guards incident writes, checks tenant ownership and rolls back a failed scope insert", async () => {
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
    const [orgA] = await db.insert(organizations).values({ code: "s02-a-" + suffix, name: "Synthetic A" }).$returningId();
    const [orgB] = await db.insert(organizations).values({ code: "s02-b-" + suffix, name: "Synthetic B" }).$returningId();
    const base = {
      actorUserId: f.target.id, session: f.oldSession,
      category: "Synthetic S02", priority: "media" as const, origin: "central" as const,
      description: "Synthetic incident", address: "Synthetic address",
      latitude: -27, longitude: -48,
    };
    const snapshot = async () => ({
      incidents: await db.select().from(incidents).where(eq(incidents.createdByUserId, f.target.id)),
      events: await db.select().from(incidentEvents).where(eq(incidentEvents.actorUserId, f.target.id)),
      audits: await db.select().from(auditLogs).where(and(eq(auditLogs.actorUserId, f.target.id), eq(auditLogs.resourceType, "incident"))),
    });
    const before = await snapshot();
    const nonexistent = 2147483647;
    expect(await db.select().from(organizations).where(eq(organizations.id, nonexistent))).toHaveLength(0);
    await expect(createIncidentForTenant(nonexistent, base)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    const created = await createIncidentForTenant(orgA.id, base);
    expect(await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, created.id)))
      .toEqual([expect.objectContaining({ organizationId: orgA.id })]);
    // The write boundary now checks the same explicit edit permission as
    // the HTTP router. Establish the fixture's intended authorized baseline
    // rather than allowing a managed profile without any edit grant.
    const [existingEditPermission] = await db.select({ id: accessPermissions.id, active: accessPermissions.active })
      .from(accessPermissions).where(eq(accessPermissions.code, "occurrences.edit")).limit(1);
    const editPermission = existingEditPermission ?? (await db.insert(accessPermissions).values({
      code: "occurrences.edit", resource: "occurrences", action: "edit",
    }).$returningId())[0];
    if (existingEditPermission) expect(existingEditPermission.active).toBe(true);
    // Explicitly prove the formerly implicit permission is denied.
    const edit = { incidentId: created.id, actorUserId: f.target.id, session: f.oldSession, description: "Edited synthetic incident" };
    await expect(updateIncident({ ...edit, expectedTenantId: orgA.id })).rejects.toThrow("Permissão operacional");
    await db.insert(rolePermissions).values({ roleId: f.oldRole.id, permissionId: editPermission.id });
    const remove = { incidentId: created.id, actorUserId: f.target.id, session: f.oldSession, reason: "Synthetic test only" };
    const afterCreate = await snapshot();
    await expect(updateIncident({ ...edit, expectedTenantId: orgB.id })).rejects.toThrow("fora da empresa");
    await expect(permanentlyDeleteIncident({ ...remove, expectedTenantId: orgB.id })).rejects.toThrow("fora da empresa");
    expect(await snapshot()).toEqual(afterCreate);
    expect((await updateIncident({ ...edit, expectedTenantId: orgA.id })).description).toBe(edit.description);
    await assignUserRole({ userId: f.target.id, roleId: f.newRole.id, actorUserId: f.other.id });
    const afterRevocation = await snapshot();
    await expect(createIncident({ ...base, organizationId: orgA.id })).rejects.toThrow("revogada");
    await expect(updateIncident({ ...edit, expectedTenantId: orgA.id })).rejects.toThrow("revogada");
    await expect(permanentlyDeleteIncident({ ...remove, expectedTenantId: orgA.id })).rejects.toThrow("revogada");
    expect(await snapshot()).toEqual(afterRevocation);
    expect(await isLocalAuthSessionActive(f.otherSession)).toBe(true);
    const fresh = identity(f.target.id);
    await registerLocalAuthSession(fresh, syntheticHash);
    expect(await permanentlyDeleteIncident({ ...remove, session: fresh, expectedTenantId: orgA.id }))
      .toMatchObject({ incidentCode: created.code, auditPreserved: true });
    expect(await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, created.id))).toHaveLength(0);
    expect(await db.select().from(incidents).where(eq(incidents.id, created.id))).toHaveLength(0);
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, "incident"), eq(auditLogs.resourceId, created.id)));
    expect(audits.map(row => row.action).sort()).toEqual(["create", "permanent_delete", "update"]);
  }, 30_000);


  it.skipIf(!process.env.AXE_F284_BROWSER_DIST)("F284 real Mobile PWA, MySQL, network loss and manual durable replay", async () => {
    await durableMobileBrowserCase();
  }, 120_000);

  it("checks PWA real rootRouter login, tenant scope, revoked reconnect and GPS denial", async () => {
    await pwaCase();
  }, 90_000);

  it("rejects revoked signed JWTs across independent HTTP processes, restart and logout", async () => {
    await crossProcessCase();
  }, 90_000);

  it("revokes a concurrent login that commits before profile replacement", async () => {
    await concurrencyCase("login");
  }, 35_000);

  it("keeps a new session registered after the profile replacement commits", async () => {
    await concurrencyCase("replace");
  }, 35_000);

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

  it("rejects a role-definition write whose locked assignee set grew, then revokes both users on retry", async () => {
    const f=await fixture();
    const clients:Connection[]=[];
    let gate:ReturnType<typeof pauseAtUserLock>|undefined;
    let pending:Promise<PromiseSettledResult<unknown>[]>|undefined;
    try{
      for(let i=0;i<2;i++){
        const client=await createConnection(settings());clients.push(client);
        await client.query("SET SESSION time_zone = '+00:00'");
        await client.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query("SET SESSION innodb_lock_wait_timeout = 12");
      }
      gate=pauseAtUserLock(clients[0]);
      setDbForTesting(gate.database);
      pending=Promise.allSettled([updateAccessRole({roleId:f.oldRole.id,active:false,actorUserId:f.other.id})]);
      await deadline(gate.locked.promise,"role definition holds discovered users");
      setDbForTesting(drizzle({client:clients[1]}));
      await assignUserRole({userId:f.other.id,roleId:f.oldRole.id,actorUserId:f.other.id});
      const fresh=identity(f.other.id);
      await registerLocalAuthSession(fresh,syntheticHash);
      gate.release.resolve();
      const [result]=await pending;
      expect(result.status).toBe("rejected");
      if(result.status==="rejected")expect(result.reason).toMatchObject({code:"CONFLICT"});
      setDbForTesting(db);
      expect((await db.select().from(accessRoles).where(eq(accessRoles.id,f.oldRole.id)))[0].active).toBe(true);
      expect(await isLocalAuthSessionActive(f.oldSession)).toBe(true);
      expect(await isLocalAuthSessionActive(fresh)).toBe(true);
      await updateAccessRole({roleId:f.oldRole.id,active:false,actorUserId:f.other.id});
      expect((await db.select().from(accessRoles).where(eq(accessRoles.id,f.oldRole.id)))[0].active).toBe(false);
      expect(await isLocalAuthSessionActive(f.oldSession)).toBe(false);
      expect(await isLocalAuthSessionActive(f.secondSession)).toBe(false);
      expect(await isLocalAuthSessionActive(fresh)).toBe(false);
    }finally{
      gate?.release.resolve();await pending;setDbForTesting(db);
      for(const client of clients)await client.end();
    }
  },35_000);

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

// Session affinity regression: pooled GET_LOCK is reentrant on the same
// server session, so calling it before reserving a connection is unsafe.
describe("R004 ALRT distributed capacity reservation", () => {
  it("serializes callers sharing a pool and callers from independent pools, then releases the named lock", async () => {
    const poolA = createPool({ ...settings(), connectionLimit: 1 });
    const poolB = createPool({ ...settings(), connectionLimit: 1 });
    const databaseA = drizzle({ client: poolA });
    const databaseB = drizzle({ client: poolB });
    const now = Math.floor(Date.now() / 60_000) * 60_000 + 10_000;
    const source = "alrt.ingress.rate";
    try {
      await connection!.query("DELETE FROM integration_logs WHERE source = ?", [source]);
      setDbForTesting(databaseA);
      const first = Array.from({ length: 4 }, () => consumeAlrtDistributedRateLimit("global", 1, now));
      // Each invocation captures its database before its first await.
      setDbForTesting(databaseB);
      const second = Array.from({ length: 4 }, () => consumeAlrtDistributedRateLimit("global", 1, now));
      const results = await Promise.all([...first, ...second]);
      expect(results.filter(result => result.allowed)).toHaveLength(1);
      expect(results.filter(result => !result.allowed)).toEqual(
        Array.from({ length: 7 }, () => ({ allowed: false, retryAfterSeconds: 50 })),
      );
      const [rows] = await connection!.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM integration_logs WHERE source = ?", [source],
      );
      expect(Number(rows[0].total)).toBe(1);
      const [locks] = await connection!.query<RowDataPacket[]>(
        "SELECT IS_FREE_LOCK(?) AS free", ["axe:alrt:ingress:rate"],
      );
      expect(Number(locks[0].free)).toBe(1);
      expect(await consumeAlrtDistributedRateLimit("global", 1, now + 60_000))
        .toEqual({ allowed: true, retryAfterSeconds: 0 });
      const [after] = await connection!.query<RowDataPacket[]>(
        "SELECT IS_FREE_LOCK(?) AS free", ["axe:alrt:ingress:rate"],
      );
      expect(Number(after[0].free)).toBe(1);
    } finally {
      setDbForTesting(db);
      await Promise.all([poolA.end(), poolB.end()]);
      await connection!.query("DELETE FROM integration_logs WHERE source = ?", [source]);
    }
  }, 15_000);
});

// These synthetic associations model rows predating the tenant write guards.
// A tenant read must remain safe even before historical data reconciliation.
describe("R004 tenant-safe team and vehicle read model", () => {
  it("keeps GPS teams and owned vehicles visible without projecting foreign or unscoped relationships", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const [orgA, orgB] = await db.insert(organizations).values([
      { code: "read-a-" + suffix, name: "Synthetic A" },
      { code: "read-b-" + suffix, name: "Synthetic B" },
    ]).$returningId();
    const [aTeam, emptyTeam, bTeam] = await db.insert(teams).values([
      { code: "a-" + suffix, name: "Synthetic A GPS team", agency: "CI", organizationId: orgA.id },
      { code: "empty-" + suffix, name: "Synthetic empty team", agency: "CI", organizationId: orgA.id },
      { code: "b-" + suffix, name: "Synthetic B team", agency: "CI", organizationId: orgB.id },
    ]).$returningId();
    const makeVehicle = (tag: string, teamId?: number) => ({
      prefix: tag + "-" + suffix, licensePlate: tag + suffix, type: "CI", teamId,
    });
    const [owned, foreign, scopeless, foreignOnly, reverse, unassigned] = await db.insert(vehicles).values([
      makeVehicle("a1", aTeam.id),
      makeVehicle("b1", aTeam.id),
      makeVehicle("u1", aTeam.id),
      makeVehicle("b2", emptyTeam.id),
      makeVehicle("a2", bTeam.id),
      makeVehicle("a3"),
    ]).$returningId();
    await db.insert(vehicleTenantScopes).values([
      { vehicleId: owned.id, organizationId: orgA.id },
      { vehicleId: foreign.id, organizationId: orgB.id },
      { vehicleId: foreignOnly.id, organizationId: orgB.id },
      { vehicleId: reverse.id, organizationId: orgA.id },
      { vehicleId: unassigned.id, organizationId: orgA.id },
    ]);
    const teamA = await listTeamsForTenant(orgA.id);
    expect(teamA).toHaveLength(2);
    expect(teamA.find(row => row.team.id === aTeam.id)).toMatchObject({
      vehiclePrefix: "a1-" + suffix, vehicleType: "CI", vehicleStatus: "operacional",
    });
    expect(teamA.find(row => row.team.id === emptyTeam.id)).toMatchObject({
      vehiclePrefix: null, vehicleType: null, vehicleStatus: null,
    });
    expect(await listTeamsForTenant(orgA.id, bTeam.id)).toEqual([]);
    const teamB = await listTeamsForTenant(orgB.id);
    expect(teamB).toHaveLength(1);
    expect(teamB[0]).toMatchObject({
      team: { id: bTeam.id }, vehiclePrefix: null, vehicleType: null, vehicleStatus: null,
    });

    const vehicleA = await listVehiclesForTenant(orgA.id);
    expect(vehicleA.map(row => row.vehicle.id).sort((a,b)=>a-b))
      .toEqual([owned.id, reverse.id, unassigned.id].sort((a,b)=>a-b));
    expect(vehicleA.find(row => row.vehicle.id === owned.id)).toMatchObject({
      vehicle: { teamId: aTeam.id }, teamCode: "a-" + suffix, teamName: "Synthetic A GPS team",
    });
    for (const vehicle of [reverse, unassigned]) {
      expect(vehicleA.find(row => row.vehicle.id === vehicle.id)).toMatchObject({
        vehicle: { teamId: null }, teamCode: null, teamName: null,
      });
    }
    const vehicleB = await listVehiclesForTenant(orgB.id);
    expect(vehicleB.map(row => row.vehicle.id).sort((a,b)=>a-b))
      .toEqual([foreign.id, foreignOnly.id].sort((a,b)=>a-b));
    expect(vehicleB.every(row => row.vehicle.teamId === null && row.teamCode === null && row.teamName === null)).toBe(true);
    // Read filtering does not mutate historical links or invent scopes.
    expect((await db.select().from(vehicles).where(eq(vehicles.id, reverse.id)))[0].teamId).toBe(bTeam.id);
    expect(await db.select().from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId, scopeless.id))).toHaveLength(0);
  }, 15_000);
});


describe("R004 dashboard and map permission scope", () => {
  it("filters dashboard counters, incident queue and teams by each user's actual unit scope", async () => {
    const { rootRouter } = await import("./rootRouter");
    const f = await fixture();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const [orgA, orgB] = await db.insert(organizations).values([
      { code: "dash-a-" + suffix, name: "Synthetic A" },
      { code: "dash-b-" + suffix, name: "Synthetic B" },
    ]).$returningId();
    const [unitA, unitB, emptyUnit] = await db.insert(organizationalUnits).values([
      { organizationId: orgA.id, type: "unidade", code: "a-" + suffix, name: "Unit A" },
      { organizationId: orgA.id, type: "unidade", code: "b-" + suffix, name: "Unit B" },
      { organizationId: orgA.id, type: "unidade", code: "e-" + suffix, name: "Empty Unit" },
    ]).$returningId();
    const [teamA1, teamA2, teamB, foreign] = await db.insert(teams).values([
      { code: "dash-a1-" + suffix, name: "A1", agency: "CI", organizationId: orgA.id, organizationalUnitId: unitA.id },
      { code: "dash-a2-" + suffix, name: "A2", agency: "CI", organizationId: orgA.id, organizationalUnitId: unitA.id },
      { code: "dash-b1-" + suffix, name: "B1", agency: "CI", organizationId: orgA.id, organizationalUnitId: unitB.id },
      { code: "dash-f1-" + suffix, name: "Foreign", agency: "CI", organizationId: orgB.id },
    ]).$returningId();
    const [unitRole, orgRole] = await db.insert(accessRoles).values([
      { code: "dash-unit-" + suffix, name: "Synthetic unit supervisor", defaultScope: "unidade" },
      { code: "dash-org-" + suffix, name: "Synthetic organization supervisor", defaultScope: "organizacao" },
    ]).$returningId();
    for (const code of ["occurrences.view", "teams.view", "vehicles.view"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions)
        .where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: code.split(".")[0], action: "view",
      }).$returningId())[0];
      await db.insert(rolePermissions).values([
        { roleId: unitRole.id, permissionId: permission.id },
        { roleId: orgRole.id, permissionId: permission.id },
      ]);
    }
    const [scoped, empty, whole] = await db.insert(users).values([
      { openId: "dash-scoped-" + suffix, operationalRole: "supervisor", passwordHash: syntheticHash },
      { openId: "dash-empty-" + suffix, operationalRole: "supervisor", passwordHash: syntheticHash },
      { openId: "dash-whole-" + suffix, operationalRole: "supervisor", passwordHash: syntheticHash },
    ]).$returningId();
    await assignUserRole({ userId: scoped.id, roleId: unitRole.id, organizationId: orgA.id, organizationalUnitId: unitA.id, actorUserId: f.other.id });
    await assignUserRole({ userId: empty.id, roleId: unitRole.id, organizationId: orgA.id, organizationalUnitId: emptyUnit.id, actorUserId: f.other.id });
    await assignUserRole({ userId: whole.id, roleId: orgRole.id, organizationId: orgA.id, actorUserId: f.other.id });
    const common = {
      category: "Synthetic", description: "Synthetic only", address: "Synthetic address",
      latitude: "-27.0000000", longitude: "-48.0000000", createdByUserId: f.other.id,
    };
    const [incidentA1, incidentA2, incidentB, unassigned, incidentForeign] = await db.insert(incidents).values([
      { ...common, code: "dash-a1-" + suffix, assignedTeamId: teamA1.id },
      { ...common, code: "dash-a2-" + suffix, assignedTeamId: teamA2.id },
      { ...common, code: "dash-b1-" + suffix, assignedTeamId: teamB.id },
      { ...common, code: "dash-none-" + suffix },
      { ...common, code: "dash-f1-" + suffix, assignedTeamId: foreign.id },
    ]).$returningId();
    await db.insert(incidentTenantScopes).values([
      ...[incidentA1, incidentA2, incidentB, unassigned].map(incident => ({ incidentId: incident.id, organizationId: orgA.id })),
      { incidentId: incidentForeign.id, organizationId: orgB.id },
    ]);
    const [vehicleA1, vehicleA2, vehicleB, vehicleUnassigned, vehicleForeign] = await db.insert(vehicles).values([
      { prefix: "scope-a1-" + suffix, licensePlate: "a1" + suffix, type: "CI", teamId: teamA1.id },
      { prefix: "scope-a2-" + suffix, licensePlate: "a2" + suffix, type: "CI", teamId: teamA2.id },
      { prefix: "scope-b-" + suffix, licensePlate: "b1" + suffix, type: "CI", teamId: teamB.id },
      { prefix: "scope-na-" + suffix, licensePlate: "na" + suffix, type: "CI" },
      { prefix: "scope-f-" + suffix, licensePlate: "f1" + suffix, type: "CI", teamId: foreign.id },
    ]).$returningId();
    await db.insert(vehicleTenantScopes).values([
      ...[vehicleA1, vehicleA2, vehicleB, vehicleUnassigned].map(vehicle => ({ vehicleId: vehicle.id, organizationId: orgA.id })),
      { vehicleId: vehicleForeign.id, organizationId: orgB.id },
    ]);
    const caller = async (id: number) => {
      const [user] = await db.select().from(users).where(eq(users.id, id));
      return rootRouter.createCaller({
        user,
        req: { headers: { "x-organization-id": String(orgA.id) } } as import("./_core/context").TrpcContext["req"],
        res: {} as import("./_core/context").TrpcContext["res"],
      });
    };
    const sorted = (ids: number[]) => [...ids].sort((a,b)=>a-b);
    const allowedCaller = await caller(scoped.id);
    const dashboard = await allowedCaller.dashboard.summary();
    expect(dashboard).toMatchObject({ activeIncidents: 2, availableTeams: 2 });
    expect(sorted(dashboard.priorityQueue.map(incident => incident.id))).toEqual(sorted([incidentA1.id, incidentA2.id]));
    expect(sorted((await allowedCaller.teams.list()).map(row => row.team.id))).toEqual(sorted([teamA1.id, teamA2.id]));
    expect(sorted((await allowedCaller.vehicles.list()).map(row => row.vehicle.id))).toEqual(sorted([vehicleA1.id, vehicleA2.id]));
    expect(await allowedCaller.incidents.get({ incidentId: incidentA1.id })).toMatchObject({ incident: { id: incidentA1.id } });
    await expect(allowedCaller.incidents.evidence.list({ incidentId: incidentA1.id })).resolves.toBeDefined();
    await expect(allowedCaller.incidents.timeline({ incidentId: incidentA1.id })).resolves.toBeDefined();
    for (const incidentId of [unassigned.id, incidentB.id]) {
      await expect(allowedCaller.incidents.get({ incidentId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(allowedCaller.incidents.evidence.list({ incidentId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(allowedCaller.incidents.timeline({ incidentId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }

    const emptyCaller = await caller(empty.id);
    expect(await emptyCaller.dashboard.summary()).toMatchObject({ activeIncidents: 0, availableTeams: 0, priorityQueue: [] });
    expect(await emptyCaller.teams.list()).toEqual([]);
    expect(await emptyCaller.vehicles.list()).toEqual([]);
    await expect(emptyCaller.incidents.get({ incidentId: unassigned.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const orgCaller = await caller(whole.id);
    const orgDashboard = await orgCaller.dashboard.summary();
    expect(orgDashboard).toMatchObject({ activeIncidents: 4, availableTeams: 3 });
    expect(sorted(orgDashboard.priorityQueue.map(incident => incident.id)))
      .toEqual(sorted([incidentA1.id, incidentA2.id, incidentB.id, unassigned.id]));
    expect(sorted((await orgCaller.teams.list()).map(row => row.team.id))).toEqual(sorted([teamA1.id, teamA2.id, teamB.id]));
    expect(sorted((await orgCaller.vehicles.list()).map(row => row.vehicle.id))).toEqual(sorted([vehicleA1.id, vehicleA2.id, vehicleB.id, vehicleUnassigned.id]));
    expect(await orgCaller.incidents.get({ incidentId: unassigned.id })).toMatchObject({ incident: { id: unassigned.id } });
    await expect(orgCaller.incidents.evidence.list({ incidentId: unassigned.id })).resolves.toBeDefined();
    await expect(orgCaller.incidents.timeline({ incidentId: unassigned.id })).resolves.toBeDefined();

    // A team moved out of the granted unit disappears from all read models.
    await db.update(teams).set({ organizationalUnitId: unitB.id }).where(eq(teams.id, teamA2.id));
    expect(await allowedCaller.dashboard.summary()).toMatchObject({ activeIncidents: 1, availableTeams: 1 });
    expect((await allowedCaller.teams.list()).map(row => row.team.id)).toEqual([teamA1.id]);
    expect((await allowedCaller.vehicles.list()).map(row => row.vehicle.id)).toEqual([vehicleA1.id]);

    // Even an organization-default role is narrowed by an explicit team ID.
    await assignUserRole({ userId: scoped.id, roleId: orgRole.id, organizationId: orgA.id,
      teamId: teamA2.id, actorUserId: f.other.id });
    const teamCaller = await caller(scoped.id);
    expect(await teamCaller.dashboard.summary()).toMatchObject({ activeIncidents: 1, availableTeams: 1 });
    expect((await teamCaller.dashboard.summary()).priorityQueue.map(incident => incident.id)).toEqual([incidentA2.id]);
    expect((await teamCaller.teams.list()).map(row => row.team.id)).toEqual([teamA2.id]);
    expect((await teamCaller.vehicles.list()).map(row => row.vehicle.id)).toEqual([vehicleA2.id]);
  }, 30_000);
});

describe("R004 Inventory boundary with real MySQL", () => {
  it("rechecks persisted incident code, tenant, permissions and session at each local boundary", async () => {
    const { authorizeInventoryBoundary } = await import("./assetInventoryAuthorization");
    const { getIncidentByCodeForTenant } = await import("./tenantOperational");
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const [orgA, orgB] = await db.insert(organizations).values([
      { code: "inv-a-" + suffix, name: "Synthetic A" },
      { code: "inv-b-" + suffix, name: "Synthetic B" },
    ]).$returningId();
    const [role] = await db.insert(accessRoles).values({
      code: "inv-" + suffix, name: "Synthetic Inventory operator", defaultScope: "organizacao",
    }).$returningId();
    const grants: Record<string, number> = {};
    for (const code of ["occurrences.view", "occurrences.edit"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: "occurrences", action: code.split(".")[1],
      }).$returningId())[0];
      grants[code] = permission.id;
      await db.insert(rolePermissions).values({ roleId: role.id, permissionId: permission.id });
    }
    const [operator] = await db.insert(users).values({
      openId: "inv-operator-" + suffix, operationalRole: "operador", passwordHash: syntheticHash,
    }).$returningId();
    await assignUserRole({ userId: operator.id, roleId: role.id, organizationId: orgA.id, actorUserId: operator.id });
    const [actor] = await db.select().from(users).where(eq(users.id, operator.id)).limit(1);
    const session = identity(operator.id);
    await registerLocalAuthSession(session, syntheticHash);
    const code = "inv-occ-" + suffix;
    const [incident] = await db.insert(incidents).values({
      code, category: "Synthetic", description: "Synthetic Inventory test", address: "Synthetic address",
      latitude: "0.0000000", longitude: "0.0000000", createdByUserId: operator.id,
    }).$returningId();
    await db.insert(incidentTenantScopes).values({ incidentId: incident.id, organizationId: orgA.id });
    const read = { actor, session, tenantId: orgA.id, route: "search" as const };
    const write = { ...read, route: "linkOccurrence" as const, referenceId: code };
    expect(await getIncidentByCodeForTenant(orgA.id, code)).toMatchObject({ id: incident.id, code });
    expect(await getIncidentByCodeForTenant(orgB.id, code)).toBeUndefined();
    expect(await getIncidentByCodeForTenant(orgA.id, code + "-missing")).toBeUndefined();
    await expect(authorizeInventoryBoundary(read)).resolves.toBeUndefined();
    await expect(authorizeInventoryBoundary(write)).resolves.toBe(code);
    await expect(authorizeInventoryBoundary({ ...read, tenantId: orgB.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // These commits model the competing transaction winning before the next
    // authorization boundary, while an earlier HTTP request was in flight.
    await db.update(incidents).set({ status: "despachada" }).where(eq(incidents.id, incident.id));
    await expect(authorizeInventoryBoundary(write)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.update(incidents).set({ status: "triagem" }).where(eq(incidents.id, incident.id));
    await db.update(incidentTenantScopes).set({ organizationId: orgB.id }).where(eq(incidentTenantScopes.incidentId, incident.id));
    await expect(authorizeInventoryBoundary(write)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.update(incidentTenantScopes).set({ organizationId: orgA.id }).where(eq(incidentTenantScopes.incidentId, incident.id));
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, role.id), eq(rolePermissions.permissionId, grants["occurrences.edit"])));
    await expect(authorizeInventoryBoundary(write)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(authorizeInventoryBoundary(read)).resolves.toBeUndefined();
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: grants["occurrences.edit"] });
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, role.id), eq(rolePermissions.permissionId, grants["occurrences.view"])));
    await expect(authorizeInventoryBoundary(read)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: grants["occurrences.view"] });
    await expect(authorizeInventoryBoundary(write)).resolves.toBe(code);
    await db.update(localAuthSessions).set({ revokedAt: new Date() }).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)));
    await expect(authorizeInventoryBoundary(read)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(authorizeInventoryBoundary(write)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    console.log("AXD_INVENTORY_LOCAL_BOUNDARY_PASS");
  }, 30_000);
});

describe("R004 distributed pre-auth GPS admission",()=>{
  it("serializes the last admission across two HTTP processes and recovers after the database window",async()=>{
    const probes:Probe[]=[];
    const {limit,leaseSize,windowSeconds}=GPS_CLUSTER_INGRESS_POLICY;
    try{
      probes.push(await startProbe());
      probes.push(await startProbe());
      // Fresh independent replicas have no local lease. Force one remaining
      // operation in the disposable MySQL schema, with a full DB-clock window.
      await db.insert(gpsClusterIngressQuota).values({id:1,reservedCount:limit-1})
        .onDuplicateKeyUpdate({set:{reservedCount:limit-1,windowStartedAt:sql`CURRENT_TIMESTAMP(3)`}});
      const request=(node:Probe)=>centralRequest(node,"teams.recordLocation",{mutation:true,input:{teamId:1,latitude:0,longitude:0,capturedAt:new Date()}});
      const results=await Promise.all(probes.map(request));
      expect(results.map(r=>r.status).sort((a,b)=>a-b)).toEqual([401,429]);
      const [row]=await db.select().from(gpsClusterIngressQuota).where(eq(gpsClusterIngressQuota.id,1));
      expect(row.reservedCount).toBe(limit);
      expect((await Promise.all(probes.map(request))).map(r=>r.status)).toEqual([429,429]);
      for(const node of probes)expect(await centralRequest(node,"auth.me")).toMatchObject({status:200,data:null});
      await db.update(gpsClusterIngressQuota).set({windowStartedAt:sql`TIMESTAMPADD(SECOND, -${windowSeconds+1}, CURRENT_TIMESTAMP(3))`})
        .where(eq(gpsClusterIngressQuota.id,1));
      expect(await reserveGpsClusterIngress(leaseSize)).toMatchObject({granted:leaseSize,remainingMs:windowSeconds*1000});
      const [renewed]=await db.select().from(gpsClusterIngressQuota).where(eq(gpsClusterIngressQuota.id,1));
      expect(renewed.reservedCount).toBe(leaseSize);
      console.log("AXD_GPS_CLUSTER_INGRESS_PASS");
    }finally{
      await Promise.allSettled(probes.map(probe=>stopProbe(probe.child)));
      await db.delete(gpsClusterIngressQuota).where(eq(gpsClusterIngressQuota.id,1));
    }
  },30_000);
});


describe("R004 GPS admission/write revision fence",()=>{
  it("blocks committed revocation and ABA redistribution between real MySQL transactions",async()=>{
    const suffix=randomUUID().replaceAll("-","").slice(0,12);
    const [org]=await db.insert(organizations).values({code:"gps-fence-"+suffix,name:"Synthetic GPS fence"}).$returningId();
    const [team]=await db.insert(teams).values({code:"gps-team-"+suffix,name:"Synthetic fence team",agency:"Test only",organizationId:org.id}).$returningId();
    const [agent,other]=await db.insert(users).values([
      {openId:"gps-fence-a-"+suffix,operationalRole:"agente",teamId:team.id,passwordHash:syntheticHash},
      {openId:"gps-fence-b-"+suffix,operationalRole:"agente",teamId:team.id,passwordHash:syntheticHash},
    ]).$returningId();
    const [role]=await db.insert(accessRoles).values({code:"gps-fence-role-"+suffix,name:"Synthetic GPS role",defaultScope:"equipe"}).$returningId();
    const [known]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,"occurrences.transition")).limit(1);
    const permission=known??(await db.insert(accessPermissions).values({code:"occurrences.transition",resource:"occurrences",action:"transition"}).$returningId())[0];
    await db.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
    await assignUserRole({userId:agent.id,roleId:role.id,organizationId:org.id,teamId:team.id,actorUserId:agent.id});
    const [incident]=await db.insert(incidents).values({
      code:"gps-fence-"+suffix,category:"Synthetic",description:"GPS boundary",address:"Synthetic address",
      latitude:"0.0000000",longitude:"0.0000000",createdByUserId:agent.id,assignedTeamId:team.id,
      responsibleAgentId:agent.id,status:"aceita",statusRevision:1,
    }).$returningId();
    await db.insert(incidentTenantScopes).values({incidentId:incident.id,organizationId:org.id});
    await db.insert(incidentAssignments).values({incidentId:incident.id,teamId:team.id,dispatchedByUserId:agent.id,status:"aceita",acceptedAt:new Date()});
    const revoked=identity(agent.id),active=identity(agent.id);
    await registerLocalAuthSession(revoked,syntheticHash);
    await registerLocalAuthSession(active,syntheticHash);
    const client=await createConnection(settings());
    await client.query("SET SESSION time_zone = '+00:00'");
    const boundaryDb=drizzle({client});
    // No SQL mocks: pause after first successful real commit and execute the
    // competing mutation through the independent fixture connection.
    async function atBoundary(session:typeof active,mutate:()=>Promise<void>,code:string){
      let committed=0;
      const wrapped=new Proxy(boundaryDb,{
        get(target,property){
          if(property==="transaction")return async (...args:Parameters<typeof boundaryDb.transaction>)=>{
            const result=await target.transaction(...args);
            if(++committed===1)await mutate();
            return result;
          };
          const value=Reflect.get(target,property,target);
          return typeof value==="function"?value.bind(target):value;
        },
      });
      setDbForTesting(wrapped);
      try{
        await expect(recordTeamLocation({
          teamId:team.id,userId:agent.id,session,expectedTenantId:org.id,
          expectedActor:{role:"user",operationalRole:"agente",teamId:team.id},
          latitude:0,longitude:0,accuracyMeters:10,capturedAt:new Date(),
          captureId:randomUUID(),sequence:1,deviceId:"synthetic-fence-device",
        })).rejects.toMatchObject({code});
        expect(committed).toBe(1);
      }finally{setDbForTesting(db);}
    }
    try{
      await atBoundary(revoked,async()=>{
        await db.update(localAuthSessions).set({revokedAt:new Date()}).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(revoked.jti)));
      },"UNAUTHORIZED");
      await atBoundary(active,async()=>{
        // Two separate committed fixture updates model actual ownership
        // redistribution (which increments statusRevision) A -> B -> A.
        await db.update(incidents).set({responsibleAgentId:other.id,statusRevision:sql`${incidents.statusRevision}+1`}).where(eq(incidents.id,incident.id));
        await db.update(incidents).set({responsibleAgentId:agent.id,statusRevision:sql`${incidents.statusRevision}+1`}).where(eq(incidents.id,incident.id));
      },"CONFLICT");
      const [quota]=await db.select().from(gpsActorRequestQuotas).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
      expect(quota.requestCount).toBe(2);
      const [current]=await db.select().from(incidents).where(eq(incidents.id,incident.id));
      expect(current).toMatchObject({responsibleAgentId:agent.id,statusRevision:3});
      expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(0);
      expect(await db.select().from(teamLocationSequenceReceipts).where(eq(teamLocationSequenceReceipts.teamId,team.id))).toHaveLength(0);
      expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received")))).toHaveLength(0);
      const [position]=await db.select().from(teams).where(eq(teams.id,team.id));
      expect(position.lastLocationAt).toBeNull();
      // Fresh admission after the ownership cycle succeeds in both supported
      // modes: legacy without sequence first, then sequenced client.
      const common={teamId:team.id,userId:agent.id,session:active,expectedTenantId:org.id,
        expectedActor:{role:"user" as const,operationalRole:"agente" as const,teamId:team.id},
        latitude:0,longitude:0,accuracyMeters:10,capturedAt:new Date()};
      await recordTeamLocation(common);
      const firstSequenced={...common,captureId:randomUUID(),sequence:1,deviceId:"synthetic-fence-device"};
      await recordTeamLocation(firstSequenced);
      expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id))).toHaveLength(2);
      const [after]=await db.select().from(gpsActorRequestQuotas).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
      expect(after.requestCount).toBe(4);
      console.log("AXD_GPS_ADMISSION_REVISION_FENCE_PASS");

      // F282: the sequenced contract is scoped to the authenticated session
      // and team. A revoked session cannot downgrade or replay; a legitimate
      // replacement profile must establish a fresh authenticated scope.
      const firstScope=async()=>({
        history:await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id)).orderBy(teamLocations.id),
        receipts:await db.select().from(teamLocationSequenceReceipts).where(eq(teamLocationSequenceReceipts.teamId,team.id)).orderBy(teamLocationSequenceReceipts.sessionHash,teamLocationSequenceReceipts.sequence),
        audits:await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received"))).orderBy(auditLogs.id),
        position:(await db.select({lastLocationAt:teams.lastLocationAt}).from(teams).where(eq(teams.id,team.id)))[0],
      });
      const original=await firstScope();
      expect(original.history).toHaveLength(2);
      expect(original.receipts.map(row=>row.sequence)).toEqual([1]);

      // #297: the team position cannot be selected from one actor's subset
      // when another active dispatch exists, even with a valid known UUID.
      const [ambiguous]=await db.insert(incidents).values({
        code:"gps-ambiguous-"+suffix,category:"Synthetic",description:"GPS ambiguity",address:"Synthetic address",
        latitude:"0.0000000",longitude:"0.0000000",createdByUserId:other.id,assignedTeamId:team.id,
        responsibleAgentId:other.id,status:"aceita",statusRevision:1,
      }).$returningId();
      await db.insert(incidentTenantScopes).values({incidentId:ambiguous.id,organizationId:org.id});
      await db.insert(incidentAssignments).values({incidentId:ambiguous.id,teamId:team.id,dispatchedByUserId:other.id,status:"aceita",acceptedAt:new Date()});
      try{
        await expect(recordTeamLocation(firstSequenced)).rejects.toMatchObject({code:"CONFLICT"});
        await expect(recordTeamLocation({...firstSequenced,captureId:randomUUID(),sequence:2})).rejects.toMatchObject({code:"CONFLICT"});
        expect(await firstScope()).toEqual(original);
      }finally{
        await db.update(incidents).set({status:"concluida"}).where(eq(incidents.id,ambiguous.id));
      }
      // A later cancelled dispatch must not resurrect an older accepted
      // assignment with the same incident and team. Both replay and fresh
      // captures are denied before quota, receipt, map/history or audit.
      const [withdrawn]=await db.insert(incidentAssignments).values({
        incidentId:incident.id,teamId:team.id,dispatchedByUserId:agent.id,status:"cancelada",
        createdAt:new Date(Date.now()+1000),
      }).$returningId();
      try{
        await expect(recordTeamLocation(firstSequenced)).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(recordTeamLocation({...firstSequenced,captureId:randomUUID(),sequence:2})).rejects.toMatchObject({code:"FORBIDDEN"});
        expect(await firstScope()).toEqual(original);
        const [uncharged]=await db.select().from(gpsActorRequestQuotas).where(eq(gpsActorRequestQuotas.actorUserId,agent.id));
        expect(uncharged.requestCount).toBe(4);
      }finally{
        await db.delete(incidentAssignments).where(eq(incidentAssignments.id,withdrawn.id));
      }
      console.log("AXD_GPS_CURRENT_DISPATCH_FENCE_PASS");
      await db.update(localAuthSessions).set({revokedAt:new Date()}).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(active.jti)));
      const oldLegacy={...common,capturedAt:new Date(common.capturedAt.getTime()+1)};
      await expect(recordTeamLocation(oldLegacy)).rejects.toMatchObject({code:"UNAUTHORIZED"});
      await expect(recordTeamLocation({...oldLegacy,captureId:randomUUID(),sequence:2,deviceId:"synthetic-fence-device"})).rejects.toMatchObject({code:"UNAUTHORIZED"});
      expect(await firstScope()).toEqual(original);

      const renewed=identity(agent.id);
      await registerLocalAuthSession(renewed,syntheticHash);
      await recordTeamLocation({...oldLegacy,session:renewed});
      const renewedCapture={...oldLegacy,session:renewed,capturedAt:new Date(common.capturedAt.getTime()+2),
        captureId:randomUUID(),sequence:1,deviceId:"synthetic-renewed-device"};
      await recordTeamLocation(renewedCapture);
      const renewedState=await firstScope();
      expect(renewedState.history).toHaveLength(4);
      expect(renewedState.receipts.map(row=>row.sessionHash).sort()).toEqual(
        [hashLocalSessionId(active.jti),hashLocalSessionId(renewed.jti)].sort());
      expect(renewedState.receipts.every(row=>row.sequence===1)).toBe(true);
      await expect(recordTeamLocation({...oldLegacy,session:renewed,capturedAt:new Date(common.capturedAt.getTime()+3)})).rejects.toMatchObject({code:"CONFLICT"});
      expect(await firstScope()).toEqual(renewedState);

      // Establish an authorized different team through the profile replacement
      // service, which revokes the previous sessions. Only the fixture changes.
      const [newTeam]=await db.insert(teams).values({code:"gps-next-"+suffix,name:"Synthetic next team",agency:"Test only",organizationId:org.id}).$returningId();
      await db.update(users).set({teamId:newTeam.id}).where(eq(users.id,agent.id));
      await assignUserRole({userId:agent.id,roleId:role.id,organizationId:org.id,teamId:newTeam.id,actorUserId:agent.id});
      const [newIncident]=await db.insert(incidents).values({
        code:"gps-next-"+suffix,category:"Synthetic",description:"GPS new scope",address:"Synthetic address",
        latitude:"0.0000000",longitude:"0.0000000",createdByUserId:agent.id,assignedTeamId:newTeam.id,
        responsibleAgentId:agent.id,status:"aceita",statusRevision:1,
      }).$returningId();
      await db.insert(incidentTenantScopes).values({incidentId:newIncident.id,organizationId:org.id});
      await db.insert(incidentAssignments).values({incidentId:newIncident.id,teamId:newTeam.id,dispatchedByUserId:agent.id,status:"aceita",acceptedAt:new Date()});
      const newSession=identity(agent.id);
      await registerLocalAuthSession(newSession,syntheticHash);
      const switched={...common,teamId:newTeam.id,session:newSession,capturedAt:new Date(),
        expectedActor:{...common.expectedActor,teamId:newTeam.id}};
      await expect(recordTeamLocation({...switched,session:renewed})).rejects.toMatchObject({code:"UNAUTHORIZED"});
      await expect(recordTeamLocation({...common,session:newSession})).rejects.toMatchObject({code:"FORBIDDEN"});
      expect(await firstScope()).toEqual(renewedState);
      expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,newTeam.id))).toHaveLength(0);
      await recordTeamLocation(switched);
      await recordTeamLocation({...switched,capturedAt:new Date(switched.capturedAt.getTime()+1),
        captureId:randomUUID(),sequence:1,deviceId:"synthetic-next-device"});
      await expect(recordTeamLocation({...switched,capturedAt:new Date(switched.capturedAt.getTime()+2)})).rejects.toMatchObject({code:"CONFLICT"});
      expect(await db.select().from(teamLocations).where(eq(teamLocations.teamId,newTeam.id))).toHaveLength(2);
      const nextReceipts=await db.select().from(teamLocationSequenceReceipts).where(eq(teamLocationSequenceReceipts.teamId,newTeam.id));
      expect(nextReceipts).toHaveLength(1);
      expect(nextReceipts[0]).toMatchObject({sessionHash:hashLocalSessionId(newSession.jti),sequence:1,organizationId:org.id});
      expect(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,newTeam.id),eq(auditLogs.action,"location_received")))).toHaveLength(2);
      expect(await firstScope()).toEqual(renewedState);
      console.log("AXD_GPS_LEGACY_SESSION_TEAM_SCOPE_PASS");

    }finally{
      setDbForTesting(db);
      await client.end();
    }
  },30_000);
});

// #240 criterion 9 — cost of the durable registry read on every authenticated
// request and a purge policy that never removes a still-valid revocation.
// Measurements describe one disposable lab run only; they are not a
// production capacity or SLA claim.
describe("R004 #240 session registry lookup cost and purge policy", () => {
  /** Count durable SELECTs by table without changing their behaviour. */
  async function countingDatabase() {
    const counts = { local_auth_sessions: 0, users: 0, other: 0 };
    const wrapped = new Proxy(db as object, {
      get(target, prop, receiver) {
        if (prop !== "select") {
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (...args: unknown[]) => {
          const builder = (target as Record<string, (...a: unknown[]) => object>)["select"](...args);
          return new Proxy(builder, {
            get(b, p, r) {
              const value = Reflect.get(b, p, r);
              if (p === "from" && typeof value === "function") {
                return (...fromArgs: unknown[]) => {
                  const name = String((fromArgs[0] as Record<symbol, unknown> | undefined)?.[
                    Symbol.for("drizzle:Name")] ?? "other");
                  if (Object.hasOwn(counts, name)) counts[name as keyof typeof counts] += 1;
                  else counts.other += 1;
                  return (value as (...a: unknown[]) => object).apply(b, fromArgs);
                };
              }
              return typeof value === "function" ? value.bind(b) : value;
            },
          });
        };
      },
    });
    return { wrapped: wrapped as typeof db, counts };
  }
  const cookieRequest = (token: string) =>
    ({ headers: { cookie: `${COOKIE_NAME}=${token}` } }) as Parameters<typeof authenticateLocalRequest>[0];

  it("reads the durable registry exactly once per authenticated request, before the user", async () => {
    const f = await fixture();
    const token = await createLocalSessionToken(f.target.id, syntheticHash);
    const { wrapped, counts } = await countingDatabase();
    setDbForTesting(wrapped);
    try {
      for (let i = 0; i < 20; i++) {
        counts.local_auth_sessions = 0; counts.users = 0;
        expect((await authenticateLocalRequest(cookieRequest(token)))?.id).toBe(f.target.id);
        expect(counts.local_auth_sessions).toBe(1);
        expect(counts.users).toBe(1);
      }
      // A revoked session is rejected after the registry read; the user row
      // is never loaded for it.
      const revokedToken = await createLocalSessionToken(f.other.id, syntheticHash);
      const revokedIdentity = await verifyLocalSessionToken(revokedToken);
      if (!revokedIdentity) throw new Error("synthetic session missing");
      await revokeLocalAuthSession(revokedIdentity);
      counts.local_auth_sessions = 0; counts.users = 0;
      expect(await authenticateLocalRequest(cookieRequest(revokedToken))).toBeNull();
      expect(counts.local_auth_sessions).toBe(1);
      expect(counts.users).toBe(0);
      // Tokens without jti or with an invalid signature never reach MySQL.
      counts.local_auth_sessions = 0; counts.users = 0;
      expect(await authenticateLocalRequest(cookieRequest("not-a-jwt"))).toBeNull();
      expect(counts.local_auth_sessions + counts.users + counts.other).toBe(0);

      const samples: number[] = [];
      for (let i = 0; i < 200; i++) {
        const started = performance.now();
        expect((await authenticateLocalRequest(cookieRequest(token)))?.id).toBe(f.target.id);
        samples.push(performance.now() - started);
      }
      samples.sort((a, b) => a - b);
      const pct = (q: number) => Math.round(samples[Math.ceil(q * samples.length) - 1] * 10) / 10;
      console.log("AXD_SESSION_REVOCATION_LOOKUP_METRICS", JSON.stringify({
        path: "authenticateLocalRequest", samples: samples.length,
        p50Ms: pct(.5), p95Ms: pct(.95), maxMs: pct(1),
      }));
      // Generous lab ceiling for a two-query loopback path on a shared runner.
      expect(pct(.95)).toBeLessThanOrEqual(250);
    } finally {
      setDbForTesting(db);
    }
  }, 60_000);

  it("keeps concurrent authenticated HTTP bounded on two processes without touching the registry", async () => {
    const f = await fixture();
    const token = await createLocalSessionToken(f.target.id, syntheticHash);
    const session = await verifyLocalSessionToken(token);
    if (!session) throw new Error("synthetic session missing");
    const probes = [await startProbe(), await startProbe()];
    try {
      const startedLoad = performance.now();
      const samples = await Promise.all(Array.from({ length: 32 }, async (_, i) => {
        const started = performance.now();
        const result = await probeRequest(probes[i % 2], "identity", token);
        return { status: result.status, data: result.data, elapsed: performance.now() - started };
      }));
      const totalMs = performance.now() - startedLoad;
      expect(samples.every(s => s.status === 200)).toBe(true);
      expect(samples.every(s => (s.data as { userId?: number }).userId === f.target.id)).toBe(true);
      const latencies = samples.map(s => s.elapsed).sort((a, b) => a - b);
      const pct = (q: number) => Math.round(latencies[Math.ceil(q * latencies.length) - 1]);
      console.log("AXD_SESSION_REVOCATION_HTTP_LOOKUP_METRICS", JSON.stringify({
        requests: 32, nodes: 2, totalMs: Math.round(totalMs),
        p50Ms: pct(.5), p95Ms: pct(.95), maxMs: pct(1),
      }));
      const rows = await db.select().from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)));
      expect(rows).toHaveLength(1);
      expect(rows[0].revokedAt).toBeNull();
      expect(rows[0].expiresAt.getTime()).toBe(session.expiresAt.getTime());
      // Logout through one node invalidates replay on the other after load.
      await revokeLocalAuthSession(session);
      for (const probe of probes) expect((await probeRequest(probe, "identity", token)).status).toBe(401);
      console.log("AXD_SESSION_REVOCATION_LOOKUP_PASS");
    } finally {
      const stopped = await Promise.allSettled(probes.map(probe => stopProbe(probe.child)));
      expect(stopped.every(result => result.status === "fulfilled")).toBe(true);
    }
  }, 60_000);

  it("purges only expired registry rows and never an active revocation", async () => {
    const f = await fixture();
    const active = identity(f.target.id);
    const revokedActive = identity(f.target.id);
    const expiredPlain = identity(f.target.id);
    const expiredRevoked = identity(f.other.id);
    for (const session of [active, revokedActive, expiredPlain, expiredRevoked])
      await registerLocalAuthSession(session, syntheticHash);
    await revokeLocalAuthSession(revokedActive);
    await revokeLocalAuthSession(expiredRevoked);
    const past = new Date(Date.now() - 60_000);
    for (const session of [expiredPlain, expiredRevoked])
      await db.update(localAuthSessions).set({ expiresAt: past })
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)));
    // A purge horizon in the future or an invalid date is refused outright.
    await expect(purgeExpiredLocalAuthSessions(new Date(Date.now() + 60_000)))
      .rejects.toThrow("Limite de expiração inválido.");
    await expect(purgeExpiredLocalAuthSessions(new Date(Number.NaN))).rejects.toThrow();
    const auditBefore = await auditCount(f.target.id);
    await purgeExpiredLocalAuthSessions(new Date());
    const hashes = (await db.select().from(localAuthSessions)).map(row => row.sessionHash);
    expect(hashes).toContain(hashLocalSessionId(active.jti));
    expect(hashes).toContain(hashLocalSessionId(revokedActive.jti));
    expect(hashes).not.toContain(hashLocalSessionId(expiredPlain.jti));
    expect(hashes).not.toContain(hashLocalSessionId(expiredRevoked.jti));
    expect(await isLocalAuthSessionActive(active)).toBe(true);
    expect(await isLocalAuthSessionActive(revokedActive)).toBe(false);
    expect(await isLocalAuthSessionActive(expiredPlain)).toBe(false);
    expect(await isLocalAuthSessionActive(expiredRevoked)).toBe(false);
    // The retained revocation keeps its durable marker; only a hash is stored.
    const [retained] = await db.select().from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(revokedActive.jti)));
    expect(retained.revokedAt).toBeInstanceOf(Date);
    expect(retained.sessionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(retained.sessionHash).not.toContain(revokedActive.jti);
    // Purge writes no audit trail and emits no session material.
    expect(await auditCount(f.target.id)).toBe(auditBefore);
    console.log("AXD_SESSION_REVOCATION_PURGE_PASS");
  }, 20_000);
});

describe("F284 candidate migration, real MySQL storage constraints only", () => {
  it("forces global command uniqueness, atomic rollback and cascade without a runtime writer", async () => {
    const { incidentTransitionCommandReceipts: receipts } = await import("../drizzle/schema");
    const f = await fixture();
    const suffix = randomUUID().slice(0, 12);
    const [org] = await db.insert(organizations).values({ code: "F284-" + suffix, name: "Synthetic" }).$returningId();
    const [team] = await db.insert(teams).values({ code: "F284-" + suffix, name: "Synthetic", agency: "Synthetic", organizationId: org.id }).$returningId();
    const create = async (code: string) => {
      const [i] = await db.insert(incidents).values({
        code, status: "aceita", statusRevision: 1, category: "Synthetic", description: "Synthetic",
        address: "Synthetic", latitude: "0", longitude: "0", assignedTeamId: team.id, createdByUserId: f.target.id,
      }).$returningId();
      return i.id;
    };
    const first = await create("F284-A-" + suffix), second = await create("F284-B-" + suffix);
    const commandId = randomUUID();
    const stored = {
      commandId, actorUserId: f.target.id, organizationId: org.id, teamId: team.id,
      sessionHash: hashLocalSessionId(f.oldSession.jti), incidentId: first, payloadHash: "a".repeat(64),
      resultStatus: "em_atendimento" as const, resultStatusRevision: 2, resultResponsibleAgentId: f.target.id,
    };
    await db.insert(receipts).values(stored);
    await expect(db.transaction(async tx => {
      // Test the rollback on global collision AFTER a losing write.
      await tx.update(incidents).set({ status: "em_atendimento", statusRevision: 2 }).where(eq(incidents.id, second));
      await tx.insert(receipts).values({ ...stored, actorUserId: f.other.id, incidentId: second });
    })).rejects.toThrow();
    expect((await db.select().from(incidents).where(eq(incidents.id, second)))[0]).toMatchObject({ status: "aceita", statusRevision: 1 });
    const rows = await db.select().from(receipts).where(eq(receipts.commandId, commandId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(stored);
    expect(rows[0].appliedAt).toBeInstanceOf(Date);
    // Model incident deletion only in this synthetic schema; no cleanup or TTL job.
    await db.delete(incidents).where(eq(incidents.id, first));
    expect(await db.select().from(receipts).where(eq(receipts.commandId, commandId))).toHaveLength(0);
    console.log("AXD_F284_RECEIPT_SCHEMA_PASS");
  }, 30_000);
});
