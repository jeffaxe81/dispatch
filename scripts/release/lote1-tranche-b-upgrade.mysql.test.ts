/**
 * Lote 1 Tranche B — synthetic MySQL 8.4 upgrade & ownership reconciliation proof.
 *
 * Runs strictly opt-in against an empty, loopback-only MySQL 8.4 schema
 * (`dispatch_r004_homologation` via `r004_test`). Proves:
 * 1. Baseline main schema (0000..0038) applies cleanly and accepts synthetic
 *    main-era rows covering valid claims, redispatch, cancelled-over-accepted,
 *    revoked/null claim, ambiguous multiple accepted rows, historical terminal
 *    incidents, and pending pre-acceptance dispatches.
 * 2. Upgrading with additive migrations 0039..0042 reconciles active valid
 *    claims into responsible_agent_id without silent fallback, marks revoked/
 *    cancelled/ambiguous active rows with ownership_claim_required = true, and
 *    preserves historical incident_assignments.claimed_by_user_id untouched.
 * 3. Reapplying migrations is idempotent.
 * 4. Post-upgrade runtime operations (changeIncidentOwnership, transitionIncident,
 *    transitionIncidentDurableLab F284 apply+replay+conflict, and recordTeamLocation)
 *    keep responsible_agent_id, ownership_claim_required, and claimed_by_user_id
 *    coherent and fail closed on every unauthorized/revoked/ambiguous path.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { eq } from "drizzle-orm";
import {
  accessPermissions,
  accessRoles,
  auditLogs,
  incidentAssignments,
  incidentTransitionCommandReceipts,
  incidents,
  organizations,
  rolePermissions,
  teams,
  users,
} from "../../drizzle/schema";
import { hashLocalPassword } from "../../server/localAuth";
import { registerLocalAuthSession } from "../../server/localAuthSessions";
import {
  assignUserRole,
  changeIncidentOwnership,
  recordTeamLocation,
  setDbForTesting,
  transitionIncident,
  transitionIncidentDurableLab,
} from "../../server/dbLegacy";

function requireLabConnectionConfig() {
  assert.equal(process.env.CI, "true", "CI=true required");
  assert.equal(process.env.NODE_ENV, "test", "NODE_ENV=test required");
  assert.equal(process.env.AXE_RUNTIME_ENV, "homologation", "AXE_RUNTIME_ENV=homologation required");
  assert.equal(process.env.AXE_R004_MYSQL_TESTS, "true", "AXE_R004_MYSQL_TESTS=true required");
  const raw = process.env.AXE_R004_MYSQL_TEST_DATABASE_URL ?? "";
  assert.equal(process.env.DATABASE_URL, raw, "DATABASE_URL must equal AXE_R004_MYSQL_TEST_DATABASE_URL");
  const url = new URL(raw);
  const port = Number(url.port || 3306);
  assert.equal(url.protocol, "mysql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/dispatch_r004_homologation");
  assert.equal(decodeURIComponent(url.username), "r004_test");
  assert.ok(url.password.length > 0);
  return {
    host: url.hostname,
    port,
    user: "r004_test",
    password: decodeURIComponent(url.password),
    database: "dispatch_r004_homologation",
    timezone: "Z" as const,
    multipleStatements: false,
  };
}

function makeMainBaselineMigrationsDir(root: string): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lote1-main-0038-"));
  const metaDir = path.join(tmpDir, "meta");
  fs.mkdirSync(metaDir, { recursive: true });
  const mainJournal = JSON.parse(
    fs.readFileSync(path.join(root, "scripts/release/lote1-main-journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  fs.writeFileSync(path.join(metaDir, "_journal.json"), JSON.stringify(mainJournal, null, 2));
  for (const entry of mainJournal.entries) {
    fs.copyFileSync(
      path.join(root, "drizzle", `${entry.tag}.sql`),
      path.join(tmpDir, `${entry.tag}.sql`),
    );
  }
  return tmpDir;
}

const newSession = (userId: number) => ({
  userId,
  jti: randomBytes(32).toString("hex"),
  expiresAt: new Date(Math.floor(Date.now() / 1000) * 1000 + 3600_000),
});

async function expectRejectsCode(work: Promise<unknown>, expectedCode: string) {
  let caught: unknown;
  try {
    await work;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught && typeof caught === "object", `Expected rejection with code ${expectedCode}`);
  assert.equal((caught as { code?: unknown }).code, expectedCode);
}

async function main() {
  const root = path.resolve(import.meta.dirname, "../..");
  const cfg = requireLabConnectionConfig();
  const conn = await createConnection(cfg);
  const db = drizzle(conn);
  const baselineDir = makeMainBaselineMigrationsDir(root);
  try {
    const [verRows] = await conn.query<RowDataPacket[]>("SELECT VERSION() AS version");
    assert.match(String(verRows[0]?.version ?? ""), /^8\.4\./, "MySQL 8.4 required");

    const [tables] = await conn.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()",
    );
    assert.equal(Number(tables[0]?.n ?? -1), 0, "Expected an empty disposable schema before upgrade proof");

    // 1. Apply immutable main baseline (0000..0038).
    await migrate(db, { migrationsFolder: baselineDir });
    const [baselineCols] = await conn.query<RowDataPacket[]>(
      "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('incidents', 'incident_assignments')",
    );
    const baselineKeySet = new Set(baselineCols.map(r => `${r.TABLE_NAME}.${r.COLUMN_NAME}`));
    assert.ok(baselineKeySet.has("incident_assignments.claimed_by_user_id"));
    assert.ok(!baselineKeySet.has("incidents.responsible_agent_id"));
    assert.ok(!baselineKeySet.has("incidents.ownership_claim_required"));

    // 2. Seed synthetic main-era data (organizations, teams, users, permissions, S1..S7).
    const pwHash = await hashLocalPassword("Synthetic-TrancheB-Lab-Only-2026!");
    const [org] = await db.insert(organizations).values({ code: "TB-ORG-1", name: "Synthetic Org" }).$returningId();
    const orgId = org.id;

    const createTeam = async (code: string) => {
      const [t] = await db.insert(teams).values({ code, name: `Team ${code}`, agency: "Lab", organizationId: orgId }).$returningId();
      return t.id;
    };
    const teamS1 = await createTeam("TB-T1");
    const teamS2 = await createTeam("TB-T2");
    const teamS3 = await createTeam("TB-T3");
    const teamS4 = await createTeam("TB-T4");
    const teamS5 = await createTeam("TB-T5");
    const teamS6 = await createTeam("TB-T6");
    const teamS7 = await createTeam("TB-T7");

    const createUser = async (name: string, operationalRole: "agente" | "supervisor", teamId: number | null) => {
      const [u] = await db.insert(users).values({
        openId: `tb-${name}`,
        username: `tb_${name}`,
        name: `Synthetic ${name}`,
        passwordHash: pwHash,
        operationalRole,
        teamId,
      }).$returningId();
      return u.id;
    };

    const agentA = await createUser("agent_a", "agente", teamS1);
    const agentB = await createUser("agent_b", "agente", teamS1);
    const agentT4 = await createUser("agent_t4", "agente", teamS4);
    const agentT4Peer = await createUser("agent_t4_peer", "agente", teamS4);
    const supervisor = await createUser("supervisor", "supervisor", null);

    // Seed RBAC permissions so post-upgrade runtime mutations execute real authorization.
    const permCodes = ["occurrences.view", "occurrences.transition", "occurrences.close", "dispatch.create"];
    const permIds: number[] = [];
    for (const code of permCodes) {
      const [resource, action] = code.split(".");
      const [p] = await db.insert(accessPermissions).values({ code, resource, action, description: code }).$returningId();
      permIds.push(p.id);
    }
    const [agentRole] = await db.insert(accessRoles).values({ code: "TB_AGENT", name: "Agent", defaultScope: "equipe" }).$returningId();
    const [supRole] = await db.insert(accessRoles).values({ code: "TB_SUP", name: "Supervisor", defaultScope: "organizacao" }).$returningId();
    for (const pid of permIds.slice(0, 3)) {
      await db.insert(rolePermissions).values({ roleId: agentRole.id, permissionId: pid });
    }
    for (const pid of permIds) {
      await db.insert(rolePermissions).values({ roleId: supRole.id, permissionId: pid });
    }

    setDbForTesting(db as unknown as Parameters<typeof setDbForTesting>[0]);
    await assignUserRole({ userId: agentA, roleId: agentRole.id, organizationId: orgId, teamId: teamS1, actorUserId: supervisor });
    await assignUserRole({ userId: agentB, roleId: agentRole.id, organizationId: orgId, teamId: teamS1, actorUserId: supervisor });
    await assignUserRole({ userId: agentT4, roleId: agentRole.id, organizationId: orgId, teamId: teamS4, actorUserId: supervisor });
    await assignUserRole({ userId: agentT4Peer, roleId: agentRole.id, organizationId: orgId, teamId: teamS4, actorUserId: supervisor });
    await assignUserRole({ userId: supervisor, roleId: supRole.id, organizationId: orgId, actorUserId: supervisor });

    // Insert S1..S7 using raw SQL against the 0038 baseline table (no responsible_agent_id column yet!).
    const seedIncident = async (code: string, status: string, assignedTeamId: number | null) => {
      const [res] = await conn.execute(
        "INSERT INTO `incidents` (`code`, `category`, `incident_priority`, `incident_status`, `status_revision`, `incident_origin`, `description`, `address`, `latitude`, `longitude`, `assigned_team_id`, `created_by_user_id`) VALUES (?, 'Synthetic', 'media', ?, 1, 'central', 'Synthetic upgrade case', 'Synthetic St', -27.1000000, -48.9000000, ?, ?)",
        [code, status, assignedTeamId, supervisor],
      );
      const id = Number((res as { insertId: number }).insertId);
      await conn.execute(
        "INSERT INTO `incident_tenant_scopes` (`incident_id`, `organization_id`) VALUES (?, ?)",
        [id, orgId],
      );
      return id;
    };

    const seedAssignment = async (
      incidentId: number,
      teamId: number,
      status: string,
      claimedByUserId: number | null,
      createdAtIso: string,
    ) => {
      await conn.execute(
        "INSERT INTO `incident_assignments` (`incident_id`, `team_id`, `dispatched_by_user_id`, `claimed_by_user_id`, `assignment_status`, `created_at`, `updated_at`) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [incidentId, teamId, supervisor, claimedByUserId, status, createdAtIso, createdAtIso],
      );
    };

    // S1: Active 'aceita' with single unambiguous 'aceita' claim by agentA.
    const s1 = await seedIncident("TB-S1", "aceita", teamS1);
    await seedAssignment(s1, teamS1, "aceita", agentA, "2026-12-30 10:00:00");

    // S2: Active 'em_atendimento' with older 'cancelada' (agentB) + newer single 'aceita' (agentA).
    const s2 = await seedIncident("TB-S2", "em_atendimento", teamS2);
    await seedAssignment(s2, teamS2, "cancelada", agentB, "2026-12-30 09:00:00");
    await seedAssignment(s2, teamS2, "aceita", agentA, "2026-12-30 10:00:00");

    // S3: Active 'em_atendimento' with older 'aceita' (agentA) superseded by newer 'cancelada' (agentA).
    const s3 = await seedIncident("TB-S3", "em_atendimento", teamS3);
    await seedAssignment(s3, teamS3, "aceita", agentA, "2026-12-30 09:00:00");
    await seedAssignment(s3, teamS3, "cancelada", agentA, "2026-12-30 10:00:00");

    // S4: Active 'pausada' with 'aceita' assignment but NULL claimed_by_user_id (revoked/pre-0038).
    const s4 = await seedIncident("TB-S4", "pausada", teamS4);
    await seedAssignment(s4, teamS4, "aceita", null, "2026-12-30 10:00:00");

    // S5: Active 'aceita' with TWO simultaneous 'aceita' assignments (ambiguous).
    const s5 = await seedIncident("TB-S5", "aceita", teamS5);
    await seedAssignment(s5, teamS5, "aceita", agentA, "2026-12-30 09:50:00");
    await seedAssignment(s5, teamS5, "aceita", agentB, "2026-12-30 10:00:00");

    // S6: Historical terminal 'concluida' incident with historical claimed_by_user_id = agentA.
    const s6 = await seedIncident("TB-S6", "concluida", teamS6);
    await seedAssignment(s6, teamS6, "concluida", agentA, "2026-12-30 08:00:00");

    // S7: Pre-acceptance 'despachada' incident with 'pendente' assignment.
    const s7 = await seedIncident("TB-S7", "despachada", teamS7);
    await seedAssignment(s7, teamS7, "pendente", null, "2026-12-30 10:00:00");

    // 3. Upgrade from main (0038) to Tranche B candidate (0039..0042) and verify idempotency.
    const candidateDir = path.join(root, "drizzle");
    await migrate(db, { migrationsFolder: candidateDir });
    await migrate(db, { migrationsFolder: candidateDir }); // Idempotent reapply.

    const fetchIncidentState = async (id: number) => {
      const [row] = await db.select({
        id: incidents.id,
        status: incidents.status,
        statusRevision: incidents.statusRevision,
        responsibleAgentId: incidents.responsibleAgentId,
        ownershipClaimRequired: incidents.ownershipClaimRequired,
      }).from(incidents).where(eq(incidents.id, id)).limit(1);
      assert.ok(row, `Incident ${id} missing`);
      return row;
    };

    // Verify all 7 reconciliation invariants.
    assert.deepEqual(await fetchIncidentState(s1), {
      id: s1, status: "aceita", statusRevision: 1, responsibleAgentId: agentA, ownershipClaimRequired: false,
    });
    assert.deepEqual(await fetchIncidentState(s2), {
      id: s2, status: "em_atendimento", statusRevision: 1, responsibleAgentId: agentA, ownershipClaimRequired: false,
    });
    assert.deepEqual(await fetchIncidentState(s3), {
      id: s3, status: "em_atendimento", statusRevision: 1, responsibleAgentId: null, ownershipClaimRequired: true,
    });
    assert.deepEqual(await fetchIncidentState(s4), {
      id: s4, status: "pausada", statusRevision: 1, responsibleAgentId: null, ownershipClaimRequired: true,
    });
    assert.deepEqual(await fetchIncidentState(s5), {
      id: s5, status: "aceita", statusRevision: 1, responsibleAgentId: null, ownershipClaimRequired: true,
    });
    assert.deepEqual(await fetchIncidentState(s6), {
      id: s6, status: "concluida", statusRevision: 1, responsibleAgentId: null, ownershipClaimRequired: false,
    });
    const [s6Assignment] = await db.select({ claimedByUserId: incidentAssignments.claimedByUserId })
      .from(incidentAssignments).where(eq(incidentAssignments.incidentId, s6)).limit(1);
    assert.equal(s6Assignment?.claimedByUserId, agentA, "Historical claimed_by_user_id must be preserved");
    assert.deepEqual(await fetchIncidentState(s7), {
      id: s7, status: "despachada", statusRevision: 1, responsibleAgentId: null, ownershipClaimRequired: false,
    });
    console.log("LOTE1_TRANCHE_B_UPGRADE_RECONCILIATION_PASS");

    // 4. Verify runtime dual-ownership coherence, GPS fence, and F284 durable transition+replay.
    const sessA = newSession(agentA);
    const sessB = newSession(agentB);
    const sessT4 = newSession(agentT4);
    const sessT4Peer = newSession(agentT4Peer);
    const sessSup = newSession(supervisor);
    for (const s of [sessA, sessB, sessT4, sessT4Peer, sessSup]) {
      await registerLocalAuthSession(s, pwHash);
    }

    // 4a. S1: agentA (reconciled owner) can transmit GPS; peer agentB on same team is denied.
    await recordTeamLocation({
      teamId: teamS1,
      userId: agentA,
      latitude: -27.1001,
      longitude: -48.9001,
      accuracyMeters: 10,
      captureId: randomUUID(),
      sequence: 1,
      deviceId: "synthetic-tb-dev-a1",
      capturedAt: new Date(),
      session: sessA,
      expectedTenantId: orgId,
    });
    await expectRejectsCode(
      recordTeamLocation({
        teamId: teamS1,
        userId: agentB,
        latitude: -27.1002,
        longitude: -48.9002,
        accuracyMeters: 10,
        captureId: randomUUID(),
        sequence: 1,
        deviceId: "synthetic-tb-dev-b1",
        capturedAt: new Date(),
        session: sessB,
        expectedTenantId: orgId,
      }),
      "FORBIDDEN",
    );

    // 4b. S1: F284 durable transition apply + exact replay + payload conflict rejection.
    const cmdId = randomUUID();
    const applied = await transitionIncidentDurableLab({
      commandId: cmdId,
      incidentId: s1,
      actorUserId: agentA,
      nextStatus: "em_atendimento",
      expectedStatus: "aceita",
      expectedStatusRevision: 1,
      expectedAssignedTeamId: teamS1,
      expectedTenantId: orgId,
      note: "Início de atendimento via comando durável F284",
      session: sessA,
    });
    assert.equal(applied.kind, "applied");
    assert.equal(applied.ack.status, "em_atendimento");
    assert.equal(applied.ack.statusRevision, 2);
    assert.equal(applied.ack.responsibleAgentId, agentA);

    const replayed = await transitionIncidentDurableLab({
      commandId: cmdId,
      incidentId: s1,
      actorUserId: agentA,
      nextStatus: "em_atendimento",
      expectedStatus: "aceita",
      expectedStatusRevision: 1,
      expectedAssignedTeamId: teamS1,
      expectedTenantId: orgId,
      note: "Início de atendimento via comando durável F284",
      session: sessA,
    });
    assert.equal(replayed.kind, "replay");
    assert.equal(replayed.ack.statusRevision, 2);

    const conflict = await transitionIncidentDurableLab({
      commandId: cmdId,
      incidentId: s1,
      actorUserId: agentA,
      nextStatus: "em_atendimento",
      expectedStatus: "aceita",
      expectedStatusRevision: 1,
      expectedAssignedTeamId: teamS1,
      expectedTenantId: orgId,
      note: "Conteúdo divergente reutilizando commandId",
      session: sessA,
    });
    assert.equal(conflict.kind, "conflict");

    const receipts = await db.select().from(incidentTransitionCommandReceipts)
      .where(eq(incidentTransitionCommandReceipts.commandId, cmdId));
    assert.equal(receipts.length, 1);
    console.log("LOTE1_TRANCHE_B_F284_DURABLE_PASS");

    // 4c. S4 (upgraded with ownership_claim_required = true): blocked until explicit claim.
    await expectRejectsCode(
      transitionIncident({
        incidentId: s4,
        actorUserId: agentT4,
        nextStatus: "em_atendimento",
        expectedStatus: "pausada",
        expectedStatusRevision: 1,
        expectedAssignedTeamId: teamS4,
        expectedTenantId: orgId,
        note: "Tentativa antes de assumir posse explícita",
        session: sessT4,
      }),
      "CONFLICT",
    );
    await expectRejectsCode(
      recordTeamLocation({
        teamId: teamS4,
        userId: agentT4,
        latitude: -27.1003,
        longitude: -48.9003,
        accuracyMeters: 10,
        captureId: randomUUID(),
        sequence: 1,
        deviceId: "synthetic-tb-dev-t4",
        capturedAt: new Date(),
        session: sessT4,
        expectedTenantId: orgId,
      }),
      "FORBIDDEN",
    );

    // Explicit claim synchronizes BOTH incidents.responsible_agent_id AND incident_assignments.claimed_by_user_id.
    const claimed = await changeIncidentOwnership({
      operation: { action: "claim", incidentId: s4, expectedStatusRevision: 1, reason: "Assumindo atendimento reconciliado" },
      actorUserId: agentT4,
      expectedTenantId: orgId,
      expectedActor: { role: "user", operationalRole: "agente", teamId: teamS4 },
      session: sessT4,
    });
    assert.equal(claimed.responsibleAgentId, agentT4);
    assert.equal(claimed.ownershipClaimRequired, false);
    assert.equal(claimed.statusRevision, 2);
    const [s4AssignAfterClaim] = await db.select({ claimedByUserId: incidentAssignments.claimedByUserId })
      .from(incidentAssignments).where(eq(incidentAssignments.incidentId, s4)).limit(1);
    assert.equal(s4AssignAfterClaim?.claimedByUserId, agentT4);

    // Release clears BOTH columns and sets ownership_claim_required = true.
    const released = await changeIncidentOwnership({
      operation: { action: "release", incidentId: s4, expectedStatusRevision: 2, reason: "Devolução controlada para troca" },
      actorUserId: agentT4,
      expectedTenantId: orgId,
      expectedActor: { role: "user", operationalRole: "agente", teamId: teamS4 },
      session: sessT4,
    });
    assert.equal(released.responsibleAgentId, null);
    assert.equal(released.ownershipClaimRequired, true);
    assert.equal(released.statusRevision, 3);
    const [s4AssignAfterRelease] = await db.select({ claimedByUserId: incidentAssignments.claimedByUserId })
      .from(incidentAssignments).where(eq(incidentAssignments.incidentId, s4)).limit(1);
    assert.equal(s4AssignAfterRelease?.claimedByUserId, null);

    // Supervisor redistribute assigns agentT4Peer on BOTH columns and audits incident + assignment.
    const redistributed = await changeIncidentOwnership({
      operation: {
        action: "redistribute",
        incidentId: s4,
        expectedStatusRevision: 3,
        targetAgentId: agentT4Peer,
        reason: "Redistribuição pela supervisão",
      },
      actorUserId: supervisor,
      expectedTenantId: orgId,
      expectedActor: { role: "user", operationalRole: "supervisor", teamId: null },
      session: sessSup,
    });
    assert.equal(redistributed.responsibleAgentId, agentT4Peer);
    assert.equal(redistributed.ownershipClaimRequired, false);
    assert.equal(redistributed.statusRevision, 4);
    const [s4AssignAfterRedist] = await db.select({ claimedByUserId: incidentAssignments.claimedByUserId })
      .from(incidentAssignments).where(eq(incidentAssignments.incidentId, s4)).limit(1);
    assert.equal(s4AssignAfterRedist?.claimedByUserId, agentT4Peer);

    // Now agentT4Peer can resume S4 and send GPS, while agentT4 is denied.
    const resumed = await transitionIncident({
      incidentId: s4,
      actorUserId: agentT4Peer,
      nextStatus: "em_atendimento",
      expectedStatus: "pausada",
      expectedStatusRevision: 4,
      expectedAssignedTeamId: teamS4,
      expectedTenantId: orgId,
      note: "Retomada após redistribuição auditada",
      session: sessT4Peer,
    });
    assert.equal(resumed.status, "em_atendimento");
    assert.equal(resumed.statusRevision, 5);

    const ownershipAudits = await db.select({ action: auditLogs.action, resourceType: auditLogs.resourceType })
      .from(auditLogs).where(eq(auditLogs.resourceId, s4));
    const incidentOwnershipActions = ownershipAudits
      .filter(row => row.resourceType === "incident")
      .map(row => row.action);
    assert.ok(incidentOwnershipActions.includes("ownership_claimed"));
    assert.ok(incidentOwnershipActions.includes("ownership_released"));
    assert.ok(incidentOwnershipActions.includes("ownership_redistributed"));
    console.log("LOTE1_TRANCHE_B_OWNERSHIP_COHERENCE_PASS");
  } finally {
    setDbForTesting(null);
    await conn.end();
    fs.rmSync(baselineDir, { recursive: true, force: true });
  }
}

await main();
