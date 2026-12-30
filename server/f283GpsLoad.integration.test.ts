// F283 / #297 — isolated GPS load, concurrency, saturation and recovery lab.
// Runs only with explicit opt-in against an empty, loopback-only MySQL 8.4
// schema and real Central HTTP processes. Measurements describe this disposable
// laboratory run only: not production capacity, sizing or an approved SLA.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import { COOKIE_NAME } from "../shared/const";
import {
  accessPermissions, accessRoles, organizations, rolePermissions, teamLocations, teams, users,
} from "../drizzle/schema";
import { teamLocationSequenceReceipts } from "../drizzle/localAuthSessionsSchema";
import { hashLocalPassword } from "./localAuth";
import { registerLocalAuthSession } from "./localAuthSessions";
import { assignTeamToIncident, assignUserRole, setDbForTesting } from "./dbLegacy";
import { createIncidentForTenant } from "./tenantOperational";
import { gpsCapturePayloadHash } from "./teamLocationCapture";
import { GPS_MAX_REQUESTS_PER_WINDOW, GPS_MAX_WRITES_PER_WINDOW } from "./teamLocationSequence";
import { pacedDelayMs, summarizePhase, validateSequenceInvariants, type LoadSample } from "./f283LoadMetrics";

const enabled = process.env.AXE_F283_LOAD_TESTS === "true";

function bounded(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

// Conservative defaults keep every load actor under the per-actor quotas.
// The limits themselves are exercised by the dedicated quota scenario.
const NODES = bounded("AXE_F283_NODES", 3, 2, 5);
const AGENTS = bounded("AXE_F283_AGENTS", 24, 4, 120);
const INTERVAL_MS = bounded("AXE_F283_INTERVAL_MS", 700, 200, 5_000);
const SUSTAINED_SECONDS = bounded("AXE_F283_SUSTAINED_SECONDS", 45, 10, 180);
const BURST_PER_AGENT = bounded("AXE_F283_BURST_PER_AGENT", 8, 2, 20);
const SAMPLE_MS = 250;
const MAX_RETRIES = 10;

function settings() {
  if (process.env.CI !== "true" || process.env.NODE_ENV !== "test" ||
      process.env.AXE_RUNTIME_ENV !== "homologation" ||
      process.env.AXE_R004_MYSQL_TESTS !== "true" || !enabled) {
    throw new Error("F283 load lab requires explicit test/homologation opt-in.");
  }
  try {
    const url = new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL ?? "");
    const port = Number(url.port || 3306);
    if (url.protocol !== "mysql:" || url.hostname !== "127.0.0.1" ||
        url.pathname !== "/dispatch_r004_homologation" ||
        decodeURIComponent(url.username) !== "r004_test" || !url.password ||
        url.search || url.hash || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: url.hostname, port, user: "r004_test", password: decodeURIComponent(url.password),
      database: "dispatch_r004_homologation", timezone: "Z" as const,
      multipleStatements: false, connectTimeout: 10_000,
    };
  } catch {
    throw new Error("F283 requires r004_test on loopback and schema dispatch_r004_homologation.");
  }
}

// Administrator access is used only to simulate database unavailability by
// killing this lab's own connections; it is never inherited by the probes.
function rootSettings() {
  const base = settings();
  const password = process.env.AXE_F283_MYSQL_ROOT_PASSWORD ?? "";
  if (password.length < 16 || password.length > 120 || /[\s'"`;\\]/.test(password)) {
    throw new Error("F283 requires a disposable lab root password.");
  }
  return { ...base, user: "root", password };
}

let connection: Connection;
let db: ReturnType<typeof drizzle>;
const identity = (userId: number) => ({
  userId, jti: randomBytes(32).toString("hex"),
  expiresAt: new Date(Math.floor(Date.now() / 1000) * 1000 + 3600_000),
});

type Probe = { child: ChildProcess; port: number; pid: number };
type Capture = {
  teamId: number; latitude: number; longitude: number; accuracyMeters: number;
  captureId: string; deviceId: string; sequence: number; capturedAt: Date;
};
type Actor = {
  index: number; userId: number; teamId: number; cookie: string;
  deviceId: string; nextSequence: number; acknowledged: Capture[];
};
type DbSample = {
  threadsConnected: number; threadsRunning: number; connections: number;
  lockWaits: number; deadlocks: number; abortedConnects: number; abortedClients: number;
};

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe.skipIf(!enabled)("F283 — GPS load, concurrency, saturation and recovery (isolated MySQL 8.4)", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const password = "F283-lab-only-" + randomBytes(18).toString("hex");
  const slots: (Probe | undefined)[] = Array.from({ length: NODES }, () => undefined);
  const children = new Set<ChildProcess>();
  const samples: LoadSample[] = [];
  const dbSamples: DbSample[] = [];
  let organizationId = 0;
  let roleId = 0;
  let passwordHash = "";
  const actors: Actor[] = [];

  const aliveNodes = () => slots.filter((probe): probe is Probe => Boolean(probe));
  function nodeFor(actorIndex: number, offset = 0) {
    const alive = aliveNodes();
    if (alive.length === 0) throw new Error("F283 has no alive Central instance");
    return alive[(actorIndex + offset) % alive.length];
  }

  async function startSlot(index: number) {
    const probe = await startProbe();
    children.add(probe.child);
    slots[index] = probe;
  }

  async function stopSlot(index: number) {
    const probe = slots[index];
    if (!probe) return;
    slots[index] = undefined;
    children.delete(probe.child);
    await stopProbe(probe.child);
  }

  async function newActor(index: number): Promise<Actor> {
    const username = `f283-agent-${index}-${suffix}`;
    const [team] = await db.insert(teams).values({
      code: `f283-t${index}-${suffix}`, name: `Synthetic F283 team ${index}`,
      agency: "Test only", organizationId,
    }).$returningId();
    const [agent] = await db.insert(users).values({
      openId: username, username, passwordHash, operationalRole: "agente", teamId: team.id,
    }).$returningId();
    await assignUserRole({ userId: agent.id, roleId, organizationId, teamId: team.id, actorUserId: agent.id });
    const session = identity(agent.id);
    await registerLocalAuthSession(session, passwordHash);
    const incident = await createIncidentForTenant(organizationId, {
      actorUserId: agent.id, session, category: "Synthetic F283 load", priority: "media",
      origin: "central", description: `Synthetic F283 load ${index}`,
      address: "Synthetic address", latitude: -27, longitude: -48,
    });
    const sent = await assignTeamToIncident({ incidentId: incident.id, teamId: team.id, actorUserId: agent.id, session });
    const login = await centralRequest(nodeFor(index), "auth.login", { mutation: true, input: { username, password } });
    expect(login.status).toBe(200);
    const cookie = login.setCookie?.split(";")[0];
    if (!cookie?.startsWith(COOKIE_NAME + "=")) throw new Error("F283 cookie missing");
    const accepted = await centralRequest(nodeFor(index), "incidents.respondToAssignment", {
      cookie, tenant: String(organizationId), mutation: true,
      input: { incidentId: incident.id, accepted: true, expectedStatusRevision: sent.statusRevision },
    });
    expect(accepted.status).toBe(200);
    return {
      index, userId: agent.id, teamId: team.id, cookie,
      deviceId: `f283dev${String(index).padStart(4, "0")}${suffix}`, nextSequence: 1, acknowledged: [],
    };
  }

  function captureFor(actor: Actor): Capture {
    const step = actor.nextSequence;
    actor.nextSequence += 1;
    return {
      teamId: actor.teamId,
      latitude: Math.round((-27 + actor.index * 0.0001 + (step % 1000) * 0.000001) * 1e7) / 1e7,
      longitude: Math.round((-48 - actor.index * 0.0001) * 1e7) / 1e7,
      accuracyMeters: 8, captureId: randomUUID(), deviceId: actor.deviceId,
      sequence: step, capturedAt: new Date(),
    };
  }

  async function send(actor: Actor, capture: Capture, probe = nodeFor(actor.index)) {
    const started = performance.now();
    const result = await centralRequest(probe, "teams.recordLocation", {
      cookie: actor.cookie, tenant: String(organizationId), mutation: true, input: capture,
    });
    const ack = result.data as { captureId?: unknown } | undefined;
    return {
      status: result.status, elapsedMs: Math.round(performance.now() - started),
      ackCaptureId: typeof ack?.captureId === "string" ? ack.captureId : undefined,
    };
  }

  /** Field-client semantics: a lost or unconfirmed capture is retried exactly
   * (same UUID, sequence, payload and timestamp), never regenerated. */
  async function sendUntilConfirmed(actor: Actor, capture: Capture, phase: string): Promise<LoadSample> {
    let lastStatus = 0;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      try {
        const result = await send(actor, capture);
        if (result.status < 500) {
          if (result.status === 200 && result.ackCaptureId !== capture.captureId) {
            return { phase, status: 0, elapsedMs: result.elapsedMs, retries: attempt, networkError: true };
          }
          return { phase, status: result.status, elapsedMs: result.elapsedMs, retries: attempt, networkError: false };
        }
        lastStatus = result.status;
      } catch {
        lastStatus = 0;
      }
      await sleep(Math.min(50 * (attempt + 1), 400));
    }
    return { phase, status: lastStatus, elapsedMs: 0, retries: MAX_RETRIES, networkError: true };
  }

  async function writeOnce(actor: Actor, phase: string) {
    const capture = captureFor(actor);
    const sample = await sendUntilConfirmed(actor, capture, phase);
    samples.push(sample);
    if (sample.status === 200) actor.acknowledged.push(capture);
    return sample;
  }

  async function runWorkers(phase: string, shouldStop: () => boolean) {
    await Promise.all(actors.map(actor => (async () => {
      while (!shouldStop()) {
        const sample = await writeOnce(actor, phase);
        expect(sample.status, `unexpected status in ${phase}`).toBe(200);
        await sleep(pacedDelayMs(INTERVAL_MS, actor.index, actors.length));
      }
    })()));
  }

  async function readDbStatus(): Promise<DbSample> {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected','Threads_running','Connections'," +
      "'Innodb_row_lock_waits','Innodb_deadlocks','Aborted_connects','Aborted_clients')",
    );
    const value = (name: string) => Number(rows.find(row => row.Variable_name === name)?.Value ?? 0);
    return {
      threadsConnected: value("Threads_connected"), threadsRunning: value("Threads_running"),
      connections: value("Connections"), lockWaits: value("Innodb_row_lock_waits"),
      deadlocks: value("Innodb_deadlocks"), abortedConnects: value("Aborted_connects"),
      abortedClients: value("Aborted_clients"),
    };
  }

  async function killLabConnections(root: Connection) {
    const [rows] = await root.query<RowDataPacket[]>(
      "SELECT ID AS id FROM information_schema.PROCESSLIST WHERE USER = 'r004_test'",
    );
    let killed = 0;
    for (const row of rows) {
      const id = Number(row.id);
      if (!Number.isInteger(id) || id < 1) continue;
      await root.query(`KILL ${id}`).catch(() => undefined);
      killed += 1;
    }
    return killed;
  }

  /** Reopens the lab reader after its connections were deliberately killed. */
  async function reopenLabConnection() {
    await connection.end().catch(() => undefined);
    connection = await createConnection(settings());
    await connection.query("SET SESSION time_zone = '+00:00'");
    db = drizzle({ client: connection });
    setDbForTesting(db);
  }

  async function verifyInvariants() {
    for (const actor of actors) {
      const history = await db.select().from(teamLocations).where(eq(teamLocations.teamId, actor.teamId));
      const receipts = await db.select().from(teamLocationSequenceReceipts)
        .where(eq(teamLocationSequenceReceipts.teamId, actor.teamId)).orderBy(teamLocationSequenceReceipts.sequence);
      const [position] = await db.select({
        lastLocationAt: teams.lastLocationAt, lastLatitude: teams.lastLatitude, lastLongitude: teams.lastLongitude,
      }).from(teams).where(eq(teams.id, actor.teamId));
      const expected = new Map(actor.acknowledged.map(capture => [capture.captureId, capture]));
      const errors = validateSequenceInvariants({
        receipts: receipts.map(receipt => ({ sequence: receipt.sequence, captureId: receipt.captureId })),
        history: history.map(row => ({ captureId: row.captureId, capturedAt: row.capturedAt })),
        expectedCaptureIds: [...expected.keys()],
        position: { lastLocationAt: position.lastLocationAt },
      });
      if (errors.length > 0) throw new Error(`F283 invariant violation (team ${actor.teamId}): ${errors.join("; ")}`);
      for (const row of history) {
        const capture = expected.get(String(row.captureId))!;
        expect(row.userId).toBe(actor.userId);
        expect(row.captureScopeOrgId).toBe(organizationId);
        expect(row.capturedAt).toEqual(capture.capturedAt);
        expect(row.capturePayloadHash).toBe(gpsCapturePayloadHash(capture));
        expect(Number(row.latitude)).toBe(capture.latitude);
      }
      for (const receipt of receipts) {
        expect(receipt.organizationId).toBe(organizationId);
        expect(receipt.deviceHash).not.toBe(actor.deviceId);
        expect(receipt.payloadHash).toBe(gpsCapturePayloadHash(expected.get(receipt.captureId)!));
      }
      if (expected.size > 0) {
        // The watermark advances only to strictly newer captures; captures that
        // share the newest millisecond may win in either order.
        const newestMs = Math.max(...[...expected.values()].map(capture => capture.capturedAt.getTime()));
        expect(position.lastLocationAt?.getTime()).toBe(newestMs);
        const newest = [...expected.values()].filter(capture => capture.capturedAt.getTime() === newestMs);
        expect(newest.some(capture =>
          Number(position.lastLatitude) === capture.latitude &&
          Number(position.lastLongitude) === capture.longitude)).toBe(true);
      }
    }
    return actors.length;
  }

  beforeAll(async () => {
    connection = await createConnection(settings());
    await connection.query("SET SESSION time_zone = '+00:00'");
    const [context] = await connection.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version");
    const [tables] = await connection.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE()");
    if (context[0].db !== "dispatch_r004_homologation" || !/^8\.4\./.test(String(context[0].version)) ||
        Number(tables[0].n) !== 0) {
      throw new Error("F283 requires an empty dedicated MySQL 8.4 schema; migration refused.");
    }
    db = drizzle({ client: connection });
    await migrate(db, { migrationsFolder: "drizzle" });
    setDbForTesting(db);
    passwordHash = await hashLocalPassword(password);
    const [org] = await db.insert(organizations).values({
      code: `f283-${suffix}`, name: "Synthetic F283 load tenant",
    }).$returningId();
    organizationId = org.id;
    const [role] = await db.insert(accessRoles).values({
      code: `f283-role-${suffix}`, name: "Synthetic F283 field role", defaultScope: "equipe",
    }).$returningId();
    roleId = role.id;
    for (const code of ["occurrences.view", "occurrences.transition"]) {
      const [existing] = await db.select({ id: accessPermissions.id }).from(accessPermissions)
        .where(eq(accessPermissions.code, code)).limit(1);
      const permission = existing ?? (await db.insert(accessPermissions).values({
        code, resource: "occurrences", action: code.split(".")[1],
      }).$returningId())[0];
      await db.insert(rolePermissions).values({ roleId, permissionId: permission.id });
    }
    for (let index = 0; index < NODES; index += 1) await startSlot(index);
    expect(new Set([process.pid, ...aliveNodes().map(probe => probe.pid)]).size).toBe(NODES + 1);
    for (let index = 0; index < AGENTS; index += 1) actors.push(await newActor(index));
  }, 300_000);

  afterAll(async () => {
    for (let index = 0; index < NODES; index += 1) await stopSlot(index).catch(() => undefined);
    setDbForTesting(null);
    await connection?.end();
  });

  it(`sustains paced GPS writes from ${AGENTS} field actors across ${NODES} Central instances`, async () => {
    const before = await readDbStatus();
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        dbSamples.push(await readDbStatus());
        await sleep(SAMPLE_MS);
      }
    })();
    const started = performance.now();
    try {
      await runWorkers("sustained", () => performance.now() - started >= SUSTAINED_SECONDS * 1000);
    } finally {
      sampling = false;
      await sampler;
    }
    const seconds = (performance.now() - started) / 1000;
    const metrics = summarizePhase("sustained", samples, seconds);
    expect(metrics).toMatchObject({ conflicts: 0, quotaDenied: 0, otherClientErrors: 0, serverErrors: 0, networkErrors: 0 });
    expect(metrics.accepted).toBeGreaterThan(0);
    const after = await readDbStatus();
    const dbMetrics = {
      samples: dbSamples.length,
      maxThreadsConnected: Math.max(...dbSamples.map(sample => sample.threadsConnected)),
      maxThreadsRunning: Math.max(...dbSamples.map(sample => sample.threadsRunning)),
      newConnections: after.connections - before.connections,
      rowLockWaits: after.lockWaits - before.lockWaits,
      deadlocks: after.deadlocks - before.deadlocks,
      abortedConnects: after.abortedConnects - before.abortedConnects,
      abortedClients: after.abortedClients - before.abortedClients,
    };
    expect(dbMetrics.deadlocks).toBe(0);
    expect(dbMetrics.samples).toBeGreaterThan(10);
    console.log("AXD_F283_LOAD_METRICS", JSON.stringify({
      nodes: NODES, actors: AGENTS, intervalMs: INTERVAL_MS, sustained: metrics, db: dbMetrics,
    }));
    console.log("AXD_F283_DB_SATURATION_PASS");
    console.log("AXD_F283_SUSTAINED_LOAD_PASS");
  }, 300_000);

  it("survives a concurrent burst, including lost-ACK replays across instances", async () => {
    // A field device emits captures strictly one after another, so every actor
    // keeps its own sequence order while all actors burst at once, rotating
    // between Central instances. The load-phase decisions here are about
    // concurrency, not sequencing (sequencing has its own scenario below).
    const burst: LoadSample[] = [];
    const started = performance.now();
    await Promise.all(actors.map(async actor => {
      for (let offset = 0; offset < BURST_PER_AGENT; offset += 1) {
        const capture = captureFor(actor);
        const primary = nodeFor(actor.index, offset);
        const sample = await sendUntilConfirmed(actor, capture, "burst");
        burst.push(sample);
        expect(sample.status, "burst status").toBe(200);
        actor.acknowledged.push(capture);
        // The first capture was committed by one instance; the field client
        // did not receive the ACK and replays it exactly on another instance.
        if (offset === 0) {
          const secondary = aliveNodes().find(probe => probe !== primary) ?? primary;
          const replay = await send(actor, capture, secondary);
          burst.push({ phase: "burst", status: replay.status, elapsedMs: replay.elapsedMs, retries: 0, networkError: false });
          expect(replay.status).toBe(200);
          expect(replay.ackCaptureId).toBe(capture.captureId);
        }
      }
    }));
    const seconds = (performance.now() - started) / 1000;
    const metrics = summarizePhase("burst", burst, seconds);
    expect(metrics).toMatchObject({ conflicts: 0, quotaDenied: 0, otherClientErrors: 0, serverErrors: 0, networkErrors: 0 });
    expect(metrics.accepted).toBe(actors.length * (BURST_PER_AGENT + 1));
    const streams = await verifyInvariants();
    console.log("AXD_F283_BURST_METRICS", JSON.stringify({ burst: metrics, streams }));
    console.log("AXD_F283_SEQUENCE_INVARIANTS_PASS");
    console.log("AXD_F283_BURST_LOAD_PASS");
  }, 300_000);

  it("rejects reordered, altered-payload and device-switched sequences across instances", async () => {
    const actor = await newActor(AGENTS + 1);
    const sendTo = (capture: Capture, nodeOffset: number) =>
      send(actor, capture, nodeFor(actor.index, nodeOffset));
    const first = captureFor(actor);
    expect((await sendTo(first, 0)).status).toBe(200);
    actor.acknowledged.push(first);
    // Same UUID with a different payload is not a replay.
    expect((await sendTo({ ...first, latitude: first.latitude + 0.001 }, 1)).status).toBe(409);
    // A newer sequence is accepted; the older one afterwards is rejected.
    const third = captureFor(actor);
    third.sequence = first.sequence + 2;
    actor.nextSequence = third.sequence + 1;
    expect((await sendTo(third, 2)).status).toBe(200);
    actor.acknowledged.push(third);
    const second = { ...captureFor(actor), sequence: first.sequence + 1, capturedAt: new Date() };
    expect((await sendTo(second, 1)).status).toBe(409);
    // Exact replay of the accepted newer capture is still idempotent.
    expect((await sendTo(third, 0)).status).toBe(200);
    // Another device cannot take over the existing stream of this session.
    const foreignDevice = { ...captureFor(actor), deviceId: `f283other${suffix}` };
    expect((await sendTo(foreignDevice, 2)).status).toBe(409);
    const persisted = await db.select().from(teamLocations).where(eq(teamLocations.teamId, actor.teamId));
    expect(persisted.map(row => String(row.captureId)).sort()).toEqual([first.captureId, third.captureId].sort());
    const receipts = await db.select().from(teamLocationSequenceReceipts)
      .where(eq(teamLocationSequenceReceipts.teamId, actor.teamId));
    expect(receipts.map(receipt => receipt.sequence).sort((a, b) => a - b)).toEqual([first.sequence, third.sequence]);
    const streams = await verifyInvariants();
    console.log("AXD_F283_SEQUENCE_SAFETY_METRICS", JSON.stringify({
      streams, rejected: 3, replayed: 1, persisted: persisted.length,
    }));
    console.log("AXD_F283_SEQUENCE_SAFETY_PASS");
  }, 120_000);

  it("recovers a terminated Central instance without duplicates or sequence regression", async () => {
    let stop = false;
    const started = performance.now();
    const workers = runWorkers("instance-recovery", () => stop);
    await sleep(1_500);
    await stopSlot(NODES - 1);
    expect(aliveNodes()).toHaveLength(NODES - 1);
    await sleep(2_000);
    const restarted = performance.now();
    await startSlot(NODES - 1);
    expect(aliveNodes()).toHaveLength(NODES);
    // The restarted instance must serve the same durable stream immediately:
    // the next sequence continues and the previous capture is idempotent.
    const actor = actors[0];
    const replay = await send(actor, actor.acknowledged[actor.acknowledged.length - 1], slots[NODES - 1]);
    expect(replay.status).toBe(200);
    await sleep(4_000);
    stop = true;
    await workers;
    const seconds = (performance.now() - started) / 1000;
    const metrics = summarizePhase("instance-recovery", samples, seconds);
    expect(metrics).toMatchObject({ conflicts: 0, quotaDenied: 0, serverErrors: 0, networkErrors: 0 });
    expect(metrics.accepted).toBeGreaterThan(0);
    await verifyInvariants();
    console.log("AXD_F283_INSTANCE_METRICS", JSON.stringify({
      instanceRecovery: metrics, downtimeMs: Math.round(restarted - started - 1_500),
    }));
    console.log("AXD_F283_INSTANCE_RECOVERY_PASS");
  }, 300_000);

  it("recovers from MySQL connection loss without duplicate or regressed sequences", async () => {
    const root = await createConnection(rootSettings());
    try {
      const [rootCheck] = await root.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version");
      expect(rootCheck[0].db).toBe("dispatch_r004_homologation");
      expect(String(rootCheck[0].version)).toMatch(/^8\.4\./);
      let killed = 0;
      const before = await readDbStatus();
      let disruptedFirstAttempts = 0;
      let firstAttempts = 0;
      const round: LoadSample[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // Every actor sends one capture at once, so the KILL lands while
        // queries and transactions are genuinely in flight. The first attempt
        // is recorded as-is; the field client then retries the same capture.
        const pending = actors.map(async actor => {
          const capture = captureFor(actor);
          try {
            const result = await send(actor, capture);
            firstAttempts += 1;
            if (result.status !== 200) disruptedFirstAttempts += 1;
          } catch {
            firstAttempts += 1;
            disruptedFirstAttempts += 1;
          }
          const sample = await sendUntilConfirmed(actor, capture, "db-recovery");
          round.push(sample);
          expect(sample.status, "db-recovery retry status").toBe(200);
          actor.acknowledged.push(capture);
        });
        await sleep(3);
        killed += await killLabConnections(root).catch(() => 0);
        await sleep(40);
        killed += await killLabConnections(root).catch(() => 0);
        await Promise.all(pending);
      }
      // The lab reader itself was killed too; reopen it before inspecting.
      await reopenLabConnection();
      const metrics = summarizePhase("db-recovery", round, round.length);
      expect(killed).toBeGreaterThan(0);
      expect(metrics).toMatchObject({ conflicts: 0, quotaDenied: 0, serverErrors: 0, networkErrors: 0 });
      expect(firstAttempts).toBe(actors.length * 3);
      // Disruption was real: at least one first attempt was interrupted, and
      // every retry was confirmed idempotently once connections were accepted.
      expect(disruptedFirstAttempts).toBeGreaterThan(0);
      for (const probe of aliveNodes()) {
        expect((await centralRequest(probe, "auth.me", { cookie: actors[0].cookie })).status).toBe(200);
      }
      const afterKills = await readDbStatus();
      expect(afterKills.abortedClients + afterKills.abortedConnects).toBeGreaterThanOrEqual(killed);
      // The killed connections were replaced: the pools reconnected.
      expect(afterKills.connections - before.connections).toBeGreaterThanOrEqual(killed);
      await verifyInvariants();
      console.log("AXD_F283_DB_RECOVERY_METRICS", JSON.stringify({
        killedConnections: killed, firstAttempts, disruptedFirstAttempts, dbRecovery: metrics, afterKills,
      }));
      console.log("AXD_F283_DB_UNAVAILABLE_RECOVERY_PASS");
    } finally {
      await root.end();
    }
  }, 300_000);

  it("enforces per-actor admission and storage quotas on a fresh actor", async () => {
    const actor = await newActor(AGENTS);
    const attempts = GPS_MAX_REQUESTS_PER_WINDOW + 20;
    // A field device emits captures one after another; concurrent captures of
    // one device would be reordered by the server and legitimately rejected
    // as non-monotonic (409), so the quota scenario keeps device order while
    // rotating between all Central instances.
    const captures: Capture[] = [];
    const statuses: number[] = [];
    const started = performance.now();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const capture = captureFor(actor);
      captures.push(capture);
      const result = await send(actor, capture, nodeFor(attempt)).catch(() => ({ status: 0, elapsedMs: 0, ackCaptureId: undefined }));
      statuses.push(result.status);
      if (result.status === 200) actor.acknowledged.push(capture);
    }
    const elapsedSeconds = (performance.now() - started) / 1000;
    const unexpected = statuses.filter(status => status !== 200 && status !== 429);
    expect(unexpected, `unexpected quota statuses: ${JSON.stringify(unexpected)}`).toEqual([]);
    const accepted = captures.filter((_, index) => statuses[index] === 200);
    const denied = statuses.filter(status => status === 429).length;
    // All attempts fit inside one quota window, so the storage quota (120 per
    // window) is the binding limit across every Central instance sharing the
    // disposable schema; admission (240 per window) is charged for all 260.
    expect(elapsedSeconds).toBeLessThan(60);
    expect(accepted).toHaveLength(GPS_MAX_WRITES_PER_WINDOW);
    expect(denied).toBe(attempts - GPS_MAX_WRITES_PER_WINDOW);
    const persisted = await db.select().from(teamLocations).where(eq(teamLocations.teamId, actor.teamId));
    const acceptedIds = new Set(accepted.map(capture => capture.captureId));
    expect(persisted).toHaveLength(accepted.length);
    expect(persisted.every(row => acceptedIds.has(String(row.captureId)))).toBe(true);
    console.log("AXD_F283_QUOTA_METRICS", JSON.stringify({
      attempts, accepted: accepted.length, denied, elapsedSeconds: Math.round(elapsedSeconds * 100) / 100,
      admissionLimit: GPS_MAX_REQUESTS_PER_WINDOW, storageLimit: GPS_MAX_WRITES_PER_WINDOW,
    }));
    console.log("AXD_F283_QUOTA_PASS");
  }, 300_000);

  it("proves durable stream invariants for every actor after all phases", async () => {
    const checks = await verifyInvariants();
    expect(checks).toBe(actors.length);
    const totals = actors.reduce((sum, actor) => sum + actor.acknowledged.length, 0);
    expect(totals).toBeGreaterThan(0);
    console.log("AXD_F283_FINAL_INVARIANTS", JSON.stringify({ streams: checks, acknowledgedCaptures: totals }));
    console.log("AXD_F283_FINAL_INVARIANTS_PASS");
  }, 120_000);

  async function startProbe(): Promise<Probe> {
    settings();
    const child = fork(fileURLToPath(new URL("./test/r004HttpProbe.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        NODE_ENV: "test", AXE_RUNTIME_ENV: "homologation", AXE_R004_MYSQL_TESTS: "true",
        AXE_R004_MYSQL_TEST_DATABASE_URL: process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
        DATABASE_URL: process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
        JWT_SECRET: process.env.JWT_SECRET,
      },
    });
    try {
      return await new Promise<Probe>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          child.removeListener("message", ready);
          child.removeListener("exit", failed);
          child.removeListener("error", failed);
        };
        const failed = () => { cleanup(); reject(new Error("F283 probe startup failed")); };
        const ready = (message: unknown) => {
          if (!message || typeof message !== "object") return;
          const info = message as { type?: string; port?: number; pid?: number };
          if (info.type !== "ready" || !Number.isInteger(info.port) || info.port! < 1 ||
              info.port! > 65535 || info.pid !== child.pid) return;
          cleanup();
          resolve({ child, port: info.port!, pid: info.pid! });
        };
        const timeout = setTimeout(failed, 20_000);
        child.on("message", ready);
        child.once("exit", failed);
        child.once("error", failed);
      });
    } catch (error) {
      if (child.pid) await stopProbe(child);
      throw error;
    }
  }
});

async function stopProbe(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    let hard: ReturnType<typeof setTimeout> | undefined;
    const exited = () => { clearTimeout(force); clearTimeout(hard); resolve(); };
    const force = setTimeout(() => {
      child.kill("SIGKILL");
      hard = setTimeout(() => { child.removeListener("exit", exited); reject(new Error("F283 probe did not exit")); }, 2_000);
    }, 3_000);
    child.once("exit", exited);
    child.kill("SIGTERM");
  });
}

async function centralRequest(probe: Probe, procedure: string, options: {
  cookie?: string; tenant?: string; mutation?: boolean; input?: unknown;
} = {}) {
  const base = "http://127.0.0.1:" + probe.port;
  const url = new URL(base + "/api/trpc/" + procedure);
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.tenant !== undefined) headers["x-organization-id"] = options.tenant;
  const input = JSON.stringify(superjson.serialize(options.input ?? null));
  if (options.mutation) {
    headers["content-type"] = "application/json";
    headers.origin = base;
    headers["sec-fetch-site"] = "same-origin";
  } else {
    url.searchParams.set("input", input);
  }
  const response = await fetch(url, {
    method: options.mutation ? "POST" : "GET", headers,
    ...(options.mutation ? { body: input } : {}),
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json().catch(() => ({})) as { result?: { data?: ReturnType<typeof superjson.serialize> } };
  return {
    status: response.status,
    data: body.result?.data === undefined ? undefined : superjson.deserialize(body.result.data),
    setCookie: response.headers.get("set-cookie"),
  };
}
