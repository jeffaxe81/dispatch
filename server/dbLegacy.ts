import { and, count, desc, eq, gte, inArray, isNotNull, isNull, like, lt, lte, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { Pool } from "mysql2/promise";
import { nanoid } from "nanoid";
import { createHash, randomUUID } from "node:crypto";
import {
  auditLogs,
  alrtIncomingEvents,
  externalIncidentReviews,
  dashboardSavedFilters,
  faqSuggestions,
  helpFavorites,
  accessPermissions,
  accessRoles,
  generalSettingEntries,
  generalSettings,
  incidentAssignments,
  incidentEvidence,
  incidentEvents,
  incidentTransitionCommandReceipts,
  incidents,
  type InsertUser,
  type User,
  teamLocations,
  gpsActorRequestQuotas,
  gpsClusterIngressQuota,
  teams,
  organizations,
  organizationalUnits,
  rolePermissions,
  users,
  userProfiles,
  userRoleAssignments,
  vehicles,
  workflowExecutions,
  workflowExecutionSteps,
  workflowVersions,
  workflows,
  integrationConnections,
  integrationCredentials,
  integrationEventCatalog,
  integrationLogs,
  integrationOpenapiOperations,
  integrationOpenapiSpecs,
  integrationWebhooks,
} from "../drizzle/schema";
import { workShiftEvents, workShiftSessions } from "../drizzle/workShiftSchema";
import { localAuthSessions, teamLocationSequenceReceipts } from "../drizzle/localAuthSessionsSchema";
import { incidentTenantScopes, vehicleTenantScopes } from "../drizzle/tenantScopeSchema";
import { workflowTenantScopes } from "./workflow/workflowTenantScopeSchema";
import { incidentEvidenceUploadAttempts } from "../drizzle/incidentEvidenceUploadSchema";
import { profilePhotoUploadAttempts } from "../drizzle/profilePhotoUploadSchema";
import { EVIDENCE_RESERVATION_STALE_MINUTES, evidenceRecoveryReason, classifyEvidenceIntegrity } from "./evidenceReconciliation";
import { assertOperationalSessionAtWriteBoundary, hashLocalSessionId, type LocalSessionIdentity } from "./localAuthSessions";
import { requirePriorityChangeJustification } from "./priorityChangeJustification";
import { assertOwnershipRole, decideIncidentOwnership, incidentOwnershipInput, ownershipPermission, type IncidentOwnershipInput } from "./incidentOwnershipInput";
import { assertCurrentIncidentTransition, assertExpectedIncidentStatusRevision, shouldRecordIncidentStart } from "./incidentTransitionConcurrency";
import { prepareIncidentTransitionCommand, runDurableIncidentTransition } from "./incidentTransitionCommand";
import { isIncidentDurableLabEnabled } from "./incidentDurableSession";
import { assertShiftHandoffRequest, assertShiftHandoffConfirmation, HANDOFF_WINDOW_MS } from "./shiftHandoff";
import { withIncidentStageEntry } from "./incidentStageMetrics";
import { assertRequiredIncidentClosureForms } from "./forms/incidentClosureFormGate";
import { incidentListOrder } from "./incidentListOrder";
import { incidentLiteralSearchPattern } from "./incidentSearchLiteral";
import { fetchIncidentStageSummary } from "./incidentStageSummary";
import type { IncidentPriority, IncidentStatus, OperationalRole } from "../shared/operations";
import type { WorkShiftAction } from "../shared/workShifts";
import { ENV } from "./_core/env";
import { assertRoleScopeRelationships, canUpdateRoleDefinition, isRoleScopeAssignmentValid, type RoleScopeAssignment } from "./accessPolicies";
import { assertRoleReactivationAllowed } from "./roleReactivationGuard";
import { reviewDelegationForAssignmentWrite } from "./administrativeDelegationReview";
import { AdministrativeDelegationDenied } from "./administrativeDelegationMode";
import { managedProfileUnavailable } from "./managedProfilePolicy";
import {
  HOMOLOGATION_PROFILES, currentHomologationRuntimeEnabled,
  isBlockedAdminForHomologation, isReservedHomologationCode, validateHomologationRoleAssignment,
} from "../shared/homologationProfiles";
import { buildRbacGrantAuditPayload, buildRbacRevocationAuditPayload } from "./rbacGrantAudit";
import { parseOpenapiDocument } from "./openapi";
import { storageGet, storagePutReservedProfilePhoto, storagePutReservedIncidentEvidence } from "./storage";
import { assertCanAddIncidentEvidence, assertCanEditIncident, assertCanReadIncident, assertCanTransitionIncident, assertIncidentClaimOwner, assertOwnTeam } from "./authorization";
import type {LockedMutationPermissionScope} from "./accessControl";
import { TRPCError } from "@trpc/server";
import { assertRecentTeamLocation } from "./teamLocationFreshness";
import { GPS_CAPTURE_ID_RE, gpsCapturePayloadHash } from "./teamLocationCapture";
import { GPS_CLUSTER_INGRESS_POLICY, type GpsClusterLease } from "./_core/gpsClusterIngress";
import { decideLocationSequence, parseLocationSequence, GPS_MAX_WRITES_PER_WINDOW, GPS_WRITE_WINDOW_SECONDS, GPS_REQUEST_WINDOW_SECONDS, GPS_MAX_REQUESTS_PER_WINDOW } from "./teamLocationSequence";
import { assertAcceptableTeamLocationAccuracy } from "./teamLocationAccuracy";
import { executeOwnWorkShiftAction, type WorkShiftStore } from "./workShiftService";
import { publishWorkShiftOperationalEvent, type WorkShiftOperationalEvent } from "./workShiftAnomalyService";
import { workflowConditionSchema } from "./workflow/workflowConditionEvaluator";
import { workflowFormRequirementSchema } from "./workflow/workflowFormRequirement";
import { workflowSlaConfigurationSchema } from "./workflow/workflowSla";

let cachedDb: ReturnType<typeof drizzle> | null = null;

export async function getDb() {
  if (!cachedDb && process.env.DATABASE_URL) cachedDb = drizzle(process.env.DATABASE_URL);
  return cachedDb;
}

export function setDbForTesting(db: ReturnType<typeof drizzle> | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("A injeção de banco é permitida somente durante testes.");
  cachedDb = db;
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  return db;
}

export async function upsertUser(user: InsertUser) {
  if (!user.openId) throw new Error("openId é obrigatório.");
  const db = await requireDb();
  const isOwner = user.openId === ENV.ownerOpenId;
  const values: InsertUser = {
    openId: user.openId,
    name: user.name ?? null,
    email: user.email?.trim().toLowerCase() ?? null,
    loginMethod: user.loginMethod ?? null,
    role: isOwner ? "admin" : (user.role ?? "user"),
    operationalRole: isOwner ? "administrador" : (user.operationalRole ?? "operador"),
    lastSignedIn: new Date(),
  };
  const updateSet: Record<string, unknown> = {
    name: values.name,
    email: values.email,
    loginMethod: values.loginMethod,
    lastSignedIn: values.lastSignedIn,
  };
  if (isOwner) {
    updateSet.role = "admin";
    updateSet.operationalRole = "administrador";
    updateSet.active = true;
  }
  const existingByOpenId = (await db.select({ id: users.id }).from(users).where(eq(users.openId, user.openId)).limit(1))[0];
  if (!existingByOpenId && values.email) {
    const preprovisioned = (await db.select({ id: users.id }).from(users).where(and(eq(users.email, values.email), eq(users.loginMethod, "preprovisioned"))).limit(1))[0];
    if (shouldLinkPreprovisionedUser({ hasExistingOpenId: false, hasCorporateEmail: Boolean(values.email), hasPreprovisionedEmail: Boolean(preprovisioned) })) {
      await db.update(users).set({ openId: values.openId, name: values.name, email: values.email, loginMethod: values.loginMethod, lastSignedIn: values.lastSignedIn, ...(isOwner ? { role: "admin" as const, operationalRole: "administrador" as const, active: true } : {}) }).where(eq(users.id, preprovisioned.id));
      await db.insert(auditLogs).values({ resourceType: "user", resourceId: preprovisioned.id, action: "manual_preprovision_linked", actorUserId: null, beforeData: { loginMethod: "preprovisioned" }, afterData: { loginMethod: values.loginMethod, email: values.email } });
      return;
    }
  }
  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await requireDb();
  return (await db.select().from(users).where(eq(users.openId, openId)).limit(1))[0];
}

export type IncidentListInput = {
  page: number;
  pageSize: number;
  search?: string;
  status?: IncidentStatus;
  priority?: IncidentPriority;
  sortOrder?: "priority" | "oldest" | "newest" | "stage-oldest";
  teamId?: number;
  openedFrom?: Date;
  openedBefore?: Date;
};

function snapshotIncident(row: typeof incidents.$inferSelect) {
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    priority: row.priority,
    category: row.category,
    origin: row.origin,
    address: row.address,
    assignedTeamId: row.assignedTeamId,
    assignedVehicleId: row.assignedVehicleId,
    responsibleAgentId: row.responsibleAgentId,
    ownershipClaimRequired: row.ownershipClaimRequired,
    updatedAt: row.updatedAt.toISOString(),
    statusRevision: row.statusRevision,
  };
}

function createIncidentCode() {
  return `OCR-${new Date().getUTCFullYear()}-${nanoid(8).toUpperCase()}`;
}

export async function listIncidents(input: IncidentListInput) {
  const db = await requireDb();
  const filters = [];
  if (input.search) {
    const pattern = incidentLiteralSearchPattern(input.search);
    filters.push(or(
      sql`${incidents.code} LIKE ${pattern} ESCAPE '!'`,
      sql`${incidents.category} LIKE ${pattern} ESCAPE '!'`,
      sql`${incidents.address} LIKE ${pattern} ESCAPE '!'`,
    ));
  }
  if (input.status) filters.push(eq(incidents.status, input.status));
  if (input.priority) filters.push(eq(incidents.priority, input.priority));
  if (input.teamId) filters.push(eq(incidents.assignedTeamId, input.teamId));
  if (input.openedFrom) filters.push(gte(incidents.createdAt, input.openedFrom));
  if (input.openedBefore) filters.push(lt(incidents.createdAt, input.openedBefore));
  const where = filters.length ? and(...filters) : undefined;
  const [rows, totalRows, stageSummary] = await Promise.all([
    db
      .select({ incident: incidents, teamCode: teams.code, teamName: teams.name, vehiclePrefix: vehicles.prefix })
      .from(incidents)
      .leftJoin(teams, eq(incidents.assignedTeamId, teams.id))
      .leftJoin(vehicles, eq(incidents.assignedVehicleId, vehicles.id))
      .where(where)
      .orderBy(...incidentListOrder(input.sortOrder))
      .limit(input.pageSize)
      .offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(incidents).where(where),
    input.status ? fetchIncidentStageSummary(db, where) : Promise.resolve(null),
  ]);
  return { rows: await withIncidentStageEntry(db, rows), total: Number(totalRows[0]?.total ?? 0), stageSummary };
}

export async function getIncidentById(incidentId: number) {
  const db = await requireDb();
  return (
    await db
      .select({ incident: incidents, teamCode: teams.code, teamName: teams.name, vehiclePrefix: vehicles.prefix })
      .from(incidents)
      .leftJoin(teams, eq(incidents.assignedTeamId, teams.id))
      .leftJoin(vehicles, eq(incidents.assignedVehicleId, vehicles.id))
      .where(eq(incidents.id, incidentId))
      .limit(1)
  )[0];
}

// The effective tenant-aware router supplies the authorized tenant. Recheck
// the canonical mapping under the same write transaction, after the incident
// row lock. The legacy internal caller may omit this argument.
async function assertIncidentWriteTenant(
  tx: Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0],
  incidentId: number,
  expectedTenantId?: number,
) {
  if (expectedTenantId === undefined) return;
  if (!Number.isSafeInteger(expectedTenantId) || expectedTenantId <= 0)
    throw new TRPCError({code:"BAD_REQUEST",message:"Empresa operacional inválida."});
  const [scope] = await tx.select({ organizationId: incidentTenantScopes.organizationId })
    .from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, incidentId)).limit(1).for("update");
  if (scope?.organizationId !== expectedTenantId)
    throw new TRPCError({code:"FORBIDDEN",message:"Ocorrência fora da empresa autorizada."});
}

type IncidentWriteActor = Pick<User,"id"|"active"|"openId"|"role"|"operationalRole"|"teamId">;
type IncidentWriteActorSnapshot = Pick<IncidentWriteActor,"role"|"operationalRole"|"teamId">;

// Role changes normally revoke the session; this additional snapshot check
// closes the interval between the router's authorization and the locked write.
function assertIncidentWriteActor(actor:IncidentWriteActor|undefined,expected?:IncidentWriteActorSnapshot):IncidentWriteActor {
  if(!actor?.active || (expected && (actor.role!==expected.role ||
     actor.operationalRole!==expected.operationalRole || actor.teamId!==expected.teamId)))
    throw new TRPCError({code:"FORBIDDEN",message:"Vínculo operacional alterado. Valide o acesso novamente."});
  return actor;
}

async function assertIncidentWriteTeam(
  tx: Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0],
  teamId:number,expectedTenantId?:number,requireActive=true,
) {
  const [team]=await tx.select({id:teams.id,active:teams.active,organizationId:teams.organizationId,organizationalUnitId:teams.organizationalUnitId})
    .from(teams).where(eq(teams.id,teamId)).limit(1).for("update");
  if(!team || (requireActive&&!team.active) ||
     (expectedTenantId!==undefined&&team.organizationId!==expectedTenantId))
    throw new TRPCError({code:"FORBIDDEN",message:"Equipe inativa ou fora da empresa autorizada."});
  return team;
}

type MutationTx=Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0];
type MutationTeam={id:number;organizationId:number|null;organizationalUnitId:number|null};
// All operational routers provide the actor snapshot; tenant-aware calls
// additionally provide the tenant. Preserve only the internal legacy
// transaction smoke contract that deliberately has neither.
async function lockMutationPermission(tx:MutationTx,actor:IncidentWriteActor,permission:string,
  input:{expectedActor?:IncidentWriteActorSnapshot;expectedTenantId?:number},
):Promise<LockedMutationPermissionScope|undefined>{
  if(input.expectedActor===undefined&&input.expectedTenantId===undefined)return;
  const {getLockedMutationPermission}=await import("./accessControl");
  return getLockedMutationPermission(tx,actor,permission);
}
async function assertMutationTarget(tx:MutationTx,scope:LockedMutationPermissionScope|undefined,
  team:MutationTeam|undefined,tenantId:number|undefined,session:LocalSessionIdentity,
){
  // Read the organization through this transaction, never from the
  // router's previous tenant selection. The team row is already locked.
  // Internal legacy calls without an explicit scope still validate a
  // concrete organization when the target team has one.
  const organizationId=tenantId??team?.organizationId??undefined;
  if(organizationId!==undefined){
    if(team&&team.organizationId!==organizationId)
      throw new TRPCError({code:"FORBIDDEN",message:"Equipe fora da empresa autorizada."});
    const [organization]=await tx.select({active:organizations.active})
      .from(organizations).where(eq(organizations.id,organizationId)).limit(1).for("share");
    if(!organization?.active)
      throw new TRPCError({code:"FORBIDDEN",message:"Organização operacional inativa ou indisponível."});
  }
  // Organizational integrity applies to legacy and managed permissions:
  // an inactive unit is not reactivated by a global/legacy role.
  if(team?.organizationalUnitId!=null){
    const [unit]=await tx.select({active:organizationalUnits.active,organizationId:organizationalUnits.organizationId})
      .from(organizationalUnits).where(eq(organizationalUnits.id,team.organizationalUnitId)).limit(1).for("share");
    if(!unit?.active||unit.organizationId!==team.organizationId)
      throw new TRPCError({code:"FORBIDDEN",message:"Vínculo da unidade organizacional indisponível ou incompatível."});
  }
  // The already-locked registry entry cannot be revoked concurrently, but
  // time can advance while waiting for incident/team/unit locks.
  if(!Number.isFinite(session.expiresAt.getTime())||session.expiresAt.getTime()<=Date.now())
    throw new TRPCError({code:"UNAUTHORIZED",message:"Sessão expirada. Entre novamente."});
  if(scope){
    const {assertLockedMutationTarget}=await import("./accessControl");
    assertLockedMutationTarget(scope,team,organizationId);
  }
}

export async function createIncident(input: {
  actorUserId: number;
  session: LocalSessionIdentity;
  expectedActor?: IncidentWriteActorSnapshot;
  organizationId?: number;
  category: string;
  priority: IncidentPriority;
  origin: typeof incidents.$inferInsert.origin;
  requesterName?: string;
  requesterContact?: string;
  description: string;
  address: string;
  latitude: number;
  longitude: number;
}) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // Guard the actual write boundary, not just the earlier tRPC read.
    // User and session rows are locked in a consistent order until commit.
    const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    // Both HTTP routers supply the actor snapshot. Direct internal fixture
    // creation remains supported; any provided organization must be live.
    const scope=await lockMutationPermission(tx,liveActor,"occurrences.create",input);
    await assertMutationTarget(tx,scope,undefined,input.organizationId,input.session);
    const [record] = await tx
      .insert(incidents)
      .values({
        code: createIncidentCode(),
        category: input.category,
        priority: input.priority,
        origin: input.origin,
        requesterName: input.requesterName ?? null,
        requesterContact: input.requesterContact ?? null,
        description: input.description,
        address: input.address,
        latitude: input.latitude.toFixed(7),
        longitude: input.longitude.toFixed(7),
        createdByUserId: input.actorUserId,
      })
      .$returningId();
    const created = (await tx.select().from(incidents).where(eq(incidents.id, record.id)).limit(1))[0];
    if (!created) throw new Error("Falha ao criar ocorrência.");
    if (input.organizationId !== undefined) {
      // The tenant link and incident are now all-or-nothing, avoiding an
      // unscoped incident when the tenant FK or scope write fails.
      await tx.insert(incidentTenantScopes).values({
        incidentId: created.id, organizationId: input.organizationId,
      });
    }
    await tx.insert(incidentEvents).values({
      incidentId: created.id,
      actorUserId: input.actorUserId,
      eventType: "occurrence_created",
      nextStatus: created.status,
      message: "Ocorrência registrada e encaminhada para triagem.",
      metadata: { origin: created.origin, priority: created.priority },
    });
    await tx.insert(auditLogs).values({
      resourceType: "incident",
      resourceId: created.id,
      action: "create",
      actorUserId: input.actorUserId,
      beforeData: null,
      afterData: snapshotIncident(created),
    });
    return created;
  });
}

export async function updateIncident(input: {
  incidentId: number;
  actorUserId: number;
  session: LocalSessionIdentity;
  expectedTenantId?: number;
  expectedActor?: IncidentWriteActorSnapshot;
  category?: string;
  priority?: IncidentPriority;
  priorityChangeReason?: string;
  requesterName?: string | null;
  requesterContact?: string | null;
  description?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
}) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // Guard the actual write boundary, not just the earlier tRPC read.
    // User and session rows are locked in a consistent order until commit.
    const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    const scope=await lockMutationPermission(tx,liveActor,"occurrences.edit",input);
    const before = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
    if (!before) throw new Error("Ocorrência não encontrada.");
    await assertIncidentWriteTenant(tx, input.incidentId, input.expectedTenantId);
    // The edit policy depends on the current status/creator as well as the
    // role. Check it after locking the current incident, not the HTTP hint.
    if(scope)assertCanEditIncident(liveActor,before);
    const team=scope&&before.assignedTeamId!==null?
      await assertIncidentWriteTeam(tx,before.assignedTeamId,input.expectedTenantId,false):undefined;
    if(scope)await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    const priorityChangeReason = requirePriorityChangeJustification(before.priority, input.priority, input.priorityChangeReason);
    const patch: Partial<typeof incidents.$inferInsert> = { updatedAt: new Date() };
    if (input.category !== undefined) patch.category = input.category;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.requesterName !== undefined) patch.requesterName = input.requesterName;
    if (input.requesterContact !== undefined) patch.requesterContact = input.requesterContact;
    if (input.description !== undefined) patch.description = input.description;
    if (input.address !== undefined) patch.address = input.address;
    if (input.latitude !== undefined) patch.latitude = input.latitude.toFixed(7);
    if (input.longitude !== undefined) patch.longitude = input.longitude.toFixed(7);
    if(scope)await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    await tx.update(incidents).set(patch).where(eq(incidents.id, input.incidentId));
    const after = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1))[0];
    if (!after) throw new Error("Falha ao atualizar ocorrência.");
    await tx.insert(incidentEvents).values({
      incidentId: after.id,
      actorUserId: input.actorUserId,
      eventType: "occurrence_updated",
      previousStatus: before.status,
      nextStatus: after.status,
      message: priorityChangeReason ? "Prioridade alterada com justificativa auditada." : "Dados da ocorrência atualizados.",
    });
    await tx.insert(auditLogs).values({
      resourceType: "incident",
      resourceId: after.id,
      action: "update",
      actorUserId: input.actorUserId,
      beforeData: snapshotIncident(before),
      afterData: priorityChangeReason ? { ...snapshotIncident(after), priorityChangeReason } : snapshotIncident(after),
    });
    return after;
  });
}

export function isIncidentDeletionConfirmationValid(input: { code: string; confirmation: string }) {
  return input.confirmation.trim().toUpperCase() === `EXCLUIR ${input.code}`.toUpperCase();
}

export function buildIncidentDeletionAuditSnapshot(input: { incident: typeof incidents.$inferSelect; assignments: Array<typeof incidentAssignments.$inferSelect>; events: Array<typeof incidentEvents.$inferSelect>; reason: string }) {
  return {
    incident: snapshotIncident(input.incident),
    assignments: input.assignments.map(assignment => ({ id: assignment.id, teamId: assignment.teamId, vehicleId: assignment.vehicleId, status: assignment.status, dispatchedAt: assignment.dispatchedAt })),
    eventCount: input.events.length,
    deletionReason: input.reason,
    deletionMode: "permanent",
  };
}

export async function permanentlyDeleteIncident(input: { incidentId: number; actorUserId: number; reason: string; session: LocalSessionIdentity; expectedTenantId?: number; expectedActor?: IncidentWriteActorSnapshot }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // Guard the actual write boundary, not just the earlier tRPC read.
    // User and session rows are locked in a consistent order until commit.
    const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    const checkAdmin=input.expectedActor?
      await (await import("./accessControl")).lockSuperAdministrator(tx,liveActor):undefined;
    const incident = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
    if (!incident) throw new Error("Ocorrência não encontrada.");
    await assertIncidentWriteTenant(tx, input.incidentId, input.expectedTenantId);
    if(checkAdmin)await assertMutationTarget(tx,undefined,undefined,input.expectedTenantId,input.session);
    const [assignments, events] = await Promise.all([
      tx.select().from(incidentAssignments).where(eq(incidentAssignments.incidentId, input.incidentId)),
      tx.select().from(incidentEvents).where(eq(incidentEvents.incidentId, input.incidentId)),
    ]);
    const affectedTeamIds = Array.from(new Set(assignments.map(assignment => assignment.teamId)));
    // Permanent DB deletion cascades the evidence references but does NOT
    // delete external storage objects. Preserve/recreate a cleanup record
    // for every object, including pre-ledger legacy uploads.
    const evidenceObjects = await tx.select({
      id: incidentEvidence.id,
      storageKey: incidentEvidence.storageKey,
      uploadedByUserId: incidentEvidence.uploadedByUserId,
    }).from(incidentEvidence).where(eq(incidentEvidence.incidentId, incident.id));
    const knownKeys = new Set<string>();
    const keys = [...new Set(evidenceObjects.map(row => row.storageKey))];
    for (let offset = 0; offset < keys.length; offset += 100) {
      const reservedKeys = await tx.select({ storageKey: incidentEvidenceUploadAttempts.storageKey })
        .from(incidentEvidenceUploadAttempts)
        .where(inArray(incidentEvidenceUploadAttempts.storageKey, keys.slice(offset, offset + 100)));
      for (const row of reservedKeys) knownKeys.add(row.storageKey);
    }
    // Older data may have several DB references to the same physical blob.
    // The reconciliation ledger has one record per key, so deduplicate.
    const legacyObjects = evidenceObjects.filter(row => {
      if (knownKeys.has(row.storageKey)) return false;
      knownKeys.add(row.storageKey);
      return true;
    });
    for (let offset = 0; offset < legacyObjects.length; offset += 100) {
      await tx.insert(incidentEvidenceUploadAttempts).values(
        legacyObjects.slice(offset, offset + 100).map(row => ({
          attemptId: randomUUID(),
          storageKey: row.storageKey,
          incidentId: incident.id,
          actorUserId: row.uploadedByUserId,
          teamId: incident.assignedTeamId ?? 0,
          evidenceId: row.id,
          state: "cleanup_required" as const,
        })),
      );
    }
    // Also capture uploads whose reservation committed but whose blob is
    // now orphaned by this deletion, and in-flight reserved attempts.
    await tx.update(incidentEvidenceUploadAttempts)
      .set({ state: "cleanup_required" })
      .where(eq(incidentEvidenceUploadAttempts.incidentId, incident.id));
    const auditSnapshot = buildIncidentDeletionAuditSnapshot({ incident, assignments, events, reason: input.reason.trim() });
    await tx.insert(auditLogs).values({
      resourceType: "incident",
      resourceId: incident.id,
      action: "permanent_delete",
      actorUserId: input.actorUserId,
      beforeData: auditSnapshot,
      afterData: { deleted: true, deletedAt: new Date().toISOString(), deletionMode: "permanent" },
    });
    // Expiry can pass while waiting for evidence/ledger locks. A failed
    // final check rolls back the audit row and every cleanup mutation.
    if(checkAdmin){
      await assertMutationTarget(tx,undefined,undefined,input.expectedTenantId,input.session);
      checkAdmin();
    }
    await tx.delete(incidents).where(eq(incidents.id, incident.id));
    if (affectedTeamIds.length) {
      const teamsWithOtherActiveIncidents = await tx.select({ teamId: incidents.assignedTeamId }).from(incidents).where(and(inArray(incidents.assignedTeamId, affectedTeamIds), inArray(incidents.status, ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada"])));
      const busyTeamIds = new Set(teamsWithOtherActiveIncidents.map(row => row.teamId).filter((id): id is number => id !== null));
      const availableTeamIds = affectedTeamIds.filter(teamId => !busyTeamIds.has(teamId));
      if (availableTeamIds.length) await tx.update(teams).set({ status: "disponivel" }).where(inArray(teams.id, availableTeamIds));
    }
    return { incidentCode: incident.code, auditPreserved: true };
  });
}

export const SOLUTION_RESET_CONFIRMATIONS = {
  operational: "ZERAR DADOS OPERACIONAIS",
  total: "ZERAR SOLUÇÃO AXE DISPATCH",
} as const;

export type SolutionResetScope = keyof typeof SOLUTION_RESET_CONFIRMATIONS;
export const SOLUTION_RESET_CONFIRMATION = SOLUTION_RESET_CONFIRMATIONS.operational;

export function isSolutionResetConfirmationValid(scope: SolutionResetScope, confirmation: string) {
  return confirmation.trim().toUpperCase() === SOLUTION_RESET_CONFIRMATIONS[scope];
}

type SolutionResetImpact = {
  occurrences: number;
  assignments: number;
  evidenceReferences: number;
  occurrenceEvents: number;
  teamLocations: number;
  workflows: number;
  workflowVersions: number;
  workflowExecutions: number;
  workflowExecutionSteps: number;
  integrationConnections: number;
  integrationCredentials: number;
  integrationWebhooks: number;
  integrationLogs: number;
  importedOpenapiSpecs: number;
  importedOpenapiOperations: number;
  users: number;
  userProfiles: number;
  userRoleAssignments: number;
  teams: number;
  vehicles: number;
};

function resetImpactTotal(impact: SolutionResetImpact) {
  return Object.values(impact).reduce((total, value) => total + value, 0);
}

export async function getSolutionResetPreview(input: { scope: SolutionResetScope; actorUserId: number }) {
  const db = await requireDb();
  const totalScope = input.scope === "total";
  const [occurrences, assignments, evidenceReferences, occurrenceEvents, teamLocationsCount, workflowsCount, workflowVersionsCount, workflowExecutionsCount, workflowExecutionStepsCount, integrationConnectionsCount, integrationCredentialsCount, integrationWebhooksCount, integrationLogsCount, importedOpenapiSpecs, importedOpenapiOperations, usersCount, userProfilesCount, userRoleAssignmentsCount, teamsCount, vehiclesCount] = await Promise.all([
    db.select({ total: count() }).from(incidents),
    db.select({ total: count() }).from(incidentAssignments),
    db.select({ total: count() }).from(incidentEvidence),
    db.select({ total: count() }).from(incidentEvents),
    db.select({ total: count() }).from(teamLocations),
    db.select({ total: count() }).from(workflows),
    db.select({ total: count() }).from(workflowVersions),
    db.select({ total: count() }).from(workflowExecutions),
    db.select({ total: count() }).from(workflowExecutionSteps),
    db.select({ total: count() }).from(integrationConnections),
    db.select({ total: count() }).from(integrationCredentials),
    db.select({ total: count() }).from(integrationWebhooks),
    db.select({ total: count() }).from(integrationLogs),
    db.select({ total: count() }).from(integrationOpenapiSpecs),
    db.select({ total: count() }).from(integrationOpenapiOperations),
    totalScope ? db.select({ total: count() }).from(users).where(ne(users.id, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
    totalScope ? db.select({ total: count() }).from(userProfiles).where(ne(userProfiles.userId, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
    totalScope ? db.select({ total: count() }).from(userRoleAssignments).where(ne(userRoleAssignments.userId, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
    totalScope ? db.select({ total: count() }).from(teams) : Promise.resolve([{ total: 0 }]),
    totalScope ? db.select({ total: count() }).from(vehicles) : Promise.resolve([{ total: 0 }]),
  ]);
  const impact: SolutionResetImpact = {
    occurrences: Number(occurrences[0]?.total ?? 0),
    assignments: Number(assignments[0]?.total ?? 0),
    evidenceReferences: Number(evidenceReferences[0]?.total ?? 0),
    occurrenceEvents: Number(occurrenceEvents[0]?.total ?? 0),
    teamLocations: Number(teamLocationsCount[0]?.total ?? 0),
    workflows: Number(workflowsCount[0]?.total ?? 0),
    workflowVersions: Number(workflowVersionsCount[0]?.total ?? 0),
    workflowExecutions: Number(workflowExecutionsCount[0]?.total ?? 0),
    workflowExecutionSteps: Number(workflowExecutionStepsCount[0]?.total ?? 0),
    integrationConnections: Number(integrationConnectionsCount[0]?.total ?? 0),
    integrationCredentials: Number(integrationCredentialsCount[0]?.total ?? 0),
    integrationWebhooks: Number(integrationWebhooksCount[0]?.total ?? 0),
    integrationLogs: Number(integrationLogsCount[0]?.total ?? 0),
    importedOpenapiSpecs: Number(importedOpenapiSpecs[0]?.total ?? 0),
    importedOpenapiOperations: Number(importedOpenapiOperations[0]?.total ?? 0),
    users: Number(usersCount[0]?.total ?? 0),
    userProfiles: Number(userProfilesCount[0]?.total ?? 0),
    userRoleAssignments: Number(userRoleAssignmentsCount[0]?.total ?? 0),
    teams: Number(teamsCount[0]?.total ?? 0),
    vehicles: Number(vehiclesCount[0]?.total ?? 0),
  };
  return {
    impact,
    totalRecords: resetImpactTotal(impact),
    scope: input.scope,
    preserved: totalScope ? ["sessão e perfil do Super Administrador que executa a ação", "catálogo de papéis e permissões", "estrutura organizacional", "configurações gerais", "catálogo interno de eventos", "log de operações"] : ["usuários e perfis", "papéis, permissões e escopos", "equipes e viaturas cadastradas", "configurações gerais", "catálogo interno de eventos", "log de operações"],
    evidenceStorageNote: "As referências de evidências são removidas; os objetos de armazenamento tornam-se inacessíveis após a remoção das chaves do banco.",
  };
}

export async function resetSolutionOperationalData(input: { actorUserId: number; reason: string; confirmation: string; scope: SolutionResetScope }, authorization?: GlobalUserAdministrationAuthorization) {
  if (!isSolutionResetConfirmationValid(input.scope, input.confirmation)) throw new Error(`Confirmação inválida. Digite exatamente \"${SOLUTION_RESET_CONFIRMATIONS[input.scope]}\".`);
  const db = await requireDb();
  const reason = input.reason.trim();
  if (reason.length < 10) throw new Error("Informe um motivo com pelo menos 10 caracteres.");

  return db.transaction(async tx => {
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization, []);
    const totalScope = input.scope === "total";
    const [occurrences, assignments, evidenceReferences, occurrenceEvents, teamLocationsCount, workflowsCount, workflowVersionsCount, workflowExecutionsCount, workflowExecutionStepsCount, integrationConnectionsCount, integrationCredentialsCount, integrationWebhooksCount, integrationLogsCount, importedOpenapiSpecs, importedOpenapiOperations, usersCount, userProfilesCount, userRoleAssignmentsCount, teamsCount, vehiclesCount] = await Promise.all([
      tx.select({ total: count() }).from(incidents),
      tx.select({ total: count() }).from(incidentAssignments),
      tx.select({ total: count() }).from(incidentEvidence),
      tx.select({ total: count() }).from(incidentEvents),
      tx.select({ total: count() }).from(teamLocations),
      tx.select({ total: count() }).from(workflows),
      tx.select({ total: count() }).from(workflowVersions),
      tx.select({ total: count() }).from(workflowExecutions),
      tx.select({ total: count() }).from(workflowExecutionSteps),
      tx.select({ total: count() }).from(integrationConnections),
      tx.select({ total: count() }).from(integrationCredentials),
      tx.select({ total: count() }).from(integrationWebhooks),
      tx.select({ total: count() }).from(integrationLogs),
      tx.select({ total: count() }).from(integrationOpenapiSpecs),
      tx.select({ total: count() }).from(integrationOpenapiOperations),
      totalScope ? tx.select({ total: count() }).from(users).where(ne(users.id, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
      totalScope ? tx.select({ total: count() }).from(userProfiles).where(ne(userProfiles.userId, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
      totalScope ? tx.select({ total: count() }).from(userRoleAssignments).where(ne(userRoleAssignments.userId, input.actorUserId)) : Promise.resolve([{ total: 0 }]),
      totalScope ? tx.select({ total: count() }).from(teams) : Promise.resolve([{ total: 0 }]),
      totalScope ? tx.select({ total: count() }).from(vehicles) : Promise.resolve([{ total: 0 }]),
    ]);
    const impact: SolutionResetImpact = {
      occurrences: Number(occurrences[0]?.total ?? 0),
      assignments: Number(assignments[0]?.total ?? 0),
      evidenceReferences: Number(evidenceReferences[0]?.total ?? 0),
      occurrenceEvents: Number(occurrenceEvents[0]?.total ?? 0),
      teamLocations: Number(teamLocationsCount[0]?.total ?? 0),
      workflows: Number(workflowsCount[0]?.total ?? 0),
      workflowVersions: Number(workflowVersionsCount[0]?.total ?? 0),
      workflowExecutions: Number(workflowExecutionsCount[0]?.total ?? 0),
      workflowExecutionSteps: Number(workflowExecutionStepsCount[0]?.total ?? 0),
      integrationConnections: Number(integrationConnectionsCount[0]?.total ?? 0),
      integrationCredentials: Number(integrationCredentialsCount[0]?.total ?? 0),
      integrationWebhooks: Number(integrationWebhooksCount[0]?.total ?? 0),
      integrationLogs: Number(integrationLogsCount[0]?.total ?? 0),
      importedOpenapiSpecs: Number(importedOpenapiSpecs[0]?.total ?? 0),
      importedOpenapiOperations: Number(importedOpenapiOperations[0]?.total ?? 0),
      users: Number(usersCount[0]?.total ?? 0),
      userProfiles: Number(userProfilesCount[0]?.total ?? 0),
      userRoleAssignments: Number(userRoleAssignmentsCount[0]?.total ?? 0),
      teams: Number(teamsCount[0]?.total ?? 0),
      vehicles: Number(vehiclesCount[0]?.total ?? 0),
    };
    const preview = {
      impact,
      totalRecords: resetImpactTotal(impact),
      scope: input.scope,
      preserved: totalScope ? ["sessão e perfil do Super Administrador que executa a ação", "catálogo de papéis e permissões", "estrutura organizacional", "configurações gerais", "catálogo interno de eventos", "log de operações"] : ["usuários e perfis", "papéis, permissões e escopos", "equipes e viaturas cadastradas", "configurações gerais", "catálogo interno de eventos", "log de operações"],
      evidenceStorageNote: "As referências de evidências são removidas; os objetos de armazenamento tornam-se inacessíveis após a remoção das chaves do banco.",
    };
    if (check) await check();
    await tx.delete(integrationLogs);
    await tx.delete(integrationWebhooks);
    await tx.delete(integrationOpenapiSpecs);
    await tx.delete(workflows);
    await tx.delete(integrationConnections);
    await tx.delete(integrationCredentials);
    await tx.delete(teamLocations);
    await tx.delete(incidents);
    if (totalScope) {
      await tx.delete(userRoleAssignments).where(ne(userRoleAssignments.userId, input.actorUserId));
      await tx.delete(userProfiles).where(ne(userProfiles.userId, input.actorUserId));
      await tx.delete(users).where(ne(users.id, input.actorUserId));
      await tx.delete(vehicles);
      await tx.delete(teams);
    }
    const completedAt = new Date().toISOString();
    await tx.insert(auditLogs).values({
      resourceType: "solution_reset",
      resourceId: 0,
      action: "operational_data_reset",
      actorUserId: input.actorUserId,
      beforeData: {
        resetScope: input.scope === "total" ? "total_solution_data" : "operational_and_simulation_data",
        reason,
        impact: preview.impact,
        totalRecords: preview.totalRecords,
        preserved: preview.preserved,
        evidenceStorageNote: preview.evidenceStorageNote,
      },
      afterData: {
        completed: true,
        completedAt,
        clearedRecordCount: preview.totalRecords,
        auditPreserved: true,
      },
    });
    return { ...preview, completedAt, auditPreserved: true };
  });
}

export async function listOperationLogs(input: { page: number; pageSize: number; resourceType?: string; search?: string }) {
  const db = await requireDb();
  const normalizedSearch = input.search?.trim();
  const where = and(
    input.resourceType ? eq(auditLogs.resourceType, input.resourceType) : undefined,
    normalizedSearch ? or(
      like(auditLogs.action, `%${normalizedSearch}%`),
      like(auditLogs.resourceType, `%${normalizedSearch}%`),
      like(users.name, `%${normalizedSearch}%`),
      like(users.email, `%${normalizedSearch}%`),
    ) : undefined,
  );
  const [rows, totalRows] = await Promise.all([
    db.select({ audit: auditLogs, actorName: users.name, actorEmail: users.email }).from(auditLogs).leftJoin(users, eq(auditLogs.actorUserId, users.id)).where(where).orderBy(desc(auditLogs.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(auditLogs).where(where),
  ]);
  return { rows, total: Number(totalRows[0]?.total ?? 0) };
}

type IncidentTransitionInput = { incidentId: number; actorUserId: number; nextStatus: IncidentStatus; note: string; expectedStatus?: IncidentStatus; expectedStatusRevision?: number; expectedTenantId?: number; expectedActor?: IncidentWriteActorSnapshot; expectedAssignedTeamId?: number | null; session: LocalSessionIdentity };

async function lockIncidentTransition(tx: MutationTx, input: IncidentTransitionInput) {
  // Guard the actual write boundary, not just the earlier tRPC read.
  // User and session rows are locked in a consistent order until commit.
  const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
    operationalRole:users.operationalRole,teamId:users.teamId})
    .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
  await assertOperationalSessionAtWriteBoundary({
    identity: input.session,
    actorUserId: input.actorUserId,
    lockUser: async () => actor,
    lockSession: async () => (await tx.select({
      userId: localAuthSessions.userId,
      expiresAt: localAuthSessions.expiresAt,
      revokedAt: localAuthSessions.revokedAt,
    }).from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
      .limit(1).for("update"))[0],
  });
  const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
  const scope=await lockMutationPermission(tx,liveActor,input.nextStatus==="concluida"?"occurrences.close":"occurrences.transition",input);
  const before = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
  if (!before) throw new TRPCError({code:"NOT_FOUND",message:"Ocorrência não encontrada."});
  await assertIncidentWriteTenant(tx,input.incidentId,input.expectedTenantId);
  assertCanTransitionIncident(liveActor,before,input.nextStatus);
  const team=before.assignedTeamId!==null?
    await assertIncidentWriteTeam(tx,before.assignedTeamId,input.expectedTenantId,liveActor.operationalRole==="agente"):undefined;
  // Authorization is authoritative before stale-state diagnostics.
  await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
  const endsAssignment=input.nextStatus==="aguardando_despacho" || input.nextStatus==="cancelada" || input.nextStatus==="concluida";
  // Select the latest row irrespective of its status. An older accepted
  // assignment must never resurrect a revoked or superseded claim.
  const assignment=before.assignedTeamId!==null && (endsAssignment || liveActor.operationalRole==="agente")?
    (await tx.select().from(incidentAssignments)
      .where(and(eq(incidentAssignments.incidentId,input.incidentId),eq(incidentAssignments.teamId,before.assignedTeamId)))
      .orderBy(desc(incidentAssignments.createdAt),desc(incidentAssignments.id)).limit(1).for("update"))[0]:undefined;
  if (liveActor.operationalRole === "agente") {
    // A former owner of an already terminal occurrence may only receive
    // the normal stale CAS conflict below, never authorize a new transition.
    const terminal=before.status==="concluida" || before.status==="cancelada";
    if(!terminal && assignment?.status!=="aceita")
      throw new TRPCError({code:"FORBIDDEN",message:"Despacho sem atribuição aceita."});
    assertIncidentClaimOwner(input.actorUserId,assignment?.claimedByUserId,"Somente o agente responsável pelo despacho pode alterar esta ocorrência.");
  }
  return { liveActor, scope, before, team, endsAssignment, assignment };
}

async function applyIncidentTransition(
  tx: MutationTx, input: IncidentTransitionInput,
  { liveActor, scope, before, team, endsAssignment, assignment }: Awaited<ReturnType<typeof lockIncidentTransition>>,
) {
  if(input.expectedAssignedTeamId!==undefined && before.assignedTeamId!==input.expectedAssignedTeamId)
    throw new TRPCError({code:"CONFLICT",message:"Equipe da ocorrência alterada. Atualize os dados."});
  assertCurrentIncidentTransition(before.status, input.nextStatus, input.expectedStatus);
  assertExpectedIncidentStatusRevision(before.statusRevision, input.expectedStatusRevision);
  // F030: gate happens inside the same incident-row-lock transaction, before changes/events/audit.
  if (input.nextStatus === "concluida") await assertRequiredIncidentClosureForms(tx, before.id, before.category);
  await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
  const now = new Date();
  const patch: Partial<typeof incidents.$inferInsert> = { status: input.nextStatus, updatedAt: now };
  if (input.nextStatus === "aceita") patch.acceptedAt = now;
  // Mirror verified assignment claim into responsibleAgentId if a legacy row
  // still had responsibleAgentId null (assertIncidentClaimOwner already verified ownership).
  if (liveActor.operationalRole === "agente" && before.responsibleAgentId == null && !before.ownershipClaimRequired)
    patch.responsibleAgentId = liveActor.id;
  if (shouldRecordIncidentStart(before.status, input.nextStatus)) patch.startedAt = now;
  if (input.nextStatus === "concluida") {
    patch.completedAt = now;
    patch.closedByUserId = input.actorUserId;
    patch.closeSummary = input.note;
  }
  if (input.nextStatus === "cancelada") patch.cancelledAt = now;
  if (input.nextStatus === "aguardando_despacho" || input.nextStatus === "despachada") {
    // The queue is unassigned. Historical team, vehicle, acceptance and
    // owner remain on the assignment and on the transition audit.
    if (input.nextStatus === "aguardando_despacho") {
      patch.assignedTeamId=null;
      patch.assignedVehicleId=null;
      patch.acceptedAt=null;
    }
    patch.responsibleAgentId = null;
    patch.ownershipClaimRequired = false;
  }
  const retired=endsAssignment && assignment &&
    (assignment.status==="pendente" || assignment.status==="aceita") ? assignment : undefined;
  const retiredStatus=input.nextStatus==="concluida" && retired?.status==="aceita" ? "concluida" : "cancelada";
  await tx.update(incidents).set({ ...patch, statusRevision: sql`${incidents.statusRevision} + 1` }).where(eq(incidents.id, input.incidentId));
  if(retired){
    await tx.update(incidentAssignments).set({status:retiredStatus,updatedAt:now})
      .where(eq(incidentAssignments.id,retired.id));
    // Retain claimedByUserId on the historical row, but a terminal
    // assignment never grants operational ownership.
    await tx.insert(auditLogs).values({
      resourceType:"assignment",resourceId:retired.id,actorUserId:input.actorUserId,
      action:input.nextStatus==="aguardando_despacho"?"release":retiredStatus==="concluida"?"complete":"cancel",
      beforeData:{incidentId:input.incidentId,teamId:retired.teamId,status:retired.status,claimedByUserId:retired.claimedByUserId},
      afterData:{incidentId:input.incidentId,teamId:retired.teamId,status:retiredStatus,claimedByUserId:retired.claimedByUserId,incidentStatus:input.nextStatus},
    });
  }
  const after = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1))[0];
  if (!after) throw new Error("Falha ao alterar status.");
  await tx.insert(incidentEvents).values({
    incidentId: after.id,
    actorUserId: input.actorUserId,
    teamId: retired?.teamId ?? after.assignedTeamId,
    eventType: "status_changed",
    ...(retired?{metadata:{assignmentId:retired.id,assignmentStatus:retiredStatus}}:{}),
    previousStatus: before.status,
    nextStatus: after.status,
    message: input.note,
  });
  await tx.insert(auditLogs).values({
    resourceType: "incident",
    resourceId: after.id,
    action: "status_transition",
    actorUserId: input.actorUserId,
    beforeData: snapshotIncident(before),
    afterData: snapshotIncident(after),
  });
  return after;
}

export async function transitionIncident(input: IncidentTransitionInput) {
  const db = await requireDb();
  return db.transaction(async tx => applyIncidentTransition(tx, input, await lockIncidentTransition(tx, input)));
}

/** F284 laboratory only. Not registered as an API or enabled by deployment configuration. */
export async function transitionIncidentDurableLab(input: IncidentTransitionInput & {
  commandId: string; expectedTenantId: number; expectedAssignedTeamId: number; expectedStatusRevision: number;
}) {
  if (!isIncidentDurableLabEnabled(process.env))
    throw new TRPCError({ code: "FORBIDDEN", message: "Comando durável disponível apenas no laboratório isolado." });
  const db = await requireDb();
  // Validate descriptor syntax before any transaction; scope below is still
  // derived from the locked rows, never accepted from the caller as proof.
  prepareIncidentTransitionCommand(input, {
    actorUserId: input.actorUserId, organizationId: input.expectedTenantId,
    teamId: input.expectedAssignedTeamId, sessionHash: hashLocalSessionId(input.session.jti),
  });
  return runDurableIncidentTransition({
    async transaction(work) {
      return db.transaction(async tx => {
        let locked: Awaited<ReturnType<typeof lockIncidentTransition>> | undefined;
        return work({
          async authorizeAndLock() {
            locked = await lockIncidentTransition(tx, input);
            if (locked.liveActor.operationalRole !== "agente" || !locked.team
                || locked.before.assignedTeamId !== input.expectedAssignedTeamId
                || locked.liveActor.teamId !== input.expectedAssignedTeamId
                || !["em_atendimento", "pausada", "concluida"].includes(input.nextStatus)) {
              throw new TRPCError({ code: "FORBIDDEN", message: "Comando fora do escopo operacional autorizado." });
            }
            return prepareIncidentTransitionCommand(input, {
              actorUserId: locked.liveActor.id,
              organizationId: input.expectedTenantId,
              teamId: locked.before.assignedTeamId,
              sessionHash: hashLocalSessionId(input.session.jti),
            });
          },
          async findReceipt(commandId) {
            const [row] = await tx.select().from(incidentTransitionCommandReceipts)
              .where(eq(incidentTransitionCommandReceipts.commandId, commandId)).limit(1);
            return row ?? null;
          },
          async apply() {
            if (!locked) throw new Error("Autorização não confirmada.");
            const after = await applyIncidentTransition(tx, { ...input, note: input.note.trim() }, locked);
            if (after.assignedTeamId === null) throw new Error("Equipe não confirmada.");
            return { id: after.id, status: after.status, statusRevision: after.statusRevision,
              assignedTeamId: after.assignedTeamId, responsibleAgentId: after.responsibleAgentId, replayed: false };
          },
          async insertReceipt(receipt) {
            await tx.insert(incidentTransitionCommandReceipts).values({
              ...receipt, resultStatus: receipt.resultStatus as IncidentStatus,
            });
          },
        });
      });
    },
    isCommandCollision(error) {
      // Drizzle wraps driver errors as cause. Do not swallow other duplicate
      // keys, SQL errors or lock timeouts, and never log the driver message.
      for (let current = error, depth = 0; current && depth < 3; depth++) {
        if (typeof current !== "object") return false;
        const e = current as { code?: string; message?: string; cause?: unknown };
        if (e.code === "ER_DUP_ENTRY" && typeof e.message === "string"
            && /for key ['`][^'`]*incident_transition_receipt_command_uq['`]/.test(e.message)) return true;
        current = e.cause;
      }
      return false;
    },
  });
}

export async function assignTeamToIncident(input: { incidentId: number; teamId: number; vehicleId?: number; actorUserId: number; estimatedArrivalMinutes?: number; expectedStatusRevision?: number; expectedTenantId?: number; expectedActor?: IncidentWriteActorSnapshot; session: LocalSessionIdentity }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // Guard the actual write boundary, not just the earlier tRPC read.
    // User and session rows are locked in a consistent order until commit.
    const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    const scope=await lockMutationPermission(tx,liveActor,"dispatch.create",input);
    const before = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
    if (!before) throw new TRPCError({code:"NOT_FOUND",message:"Ocorrência não encontrada."});
    // Keep the canonical tenant mapping and destination team locked through
    // the assignment, status update, history and audit. Do not rely on an
    // earlier router read if the team or incident moved between tenants.
    await assertIncidentWriteTenant(tx, input.incidentId, input.expectedTenantId);
    const team = (await tx.select().from(teams).where(eq(teams.id, input.teamId)).limit(1).for("update"))[0];
    if (!team || (input.expectedTenantId !== undefined && team.organizationId !== input.expectedTenantId))
      throw new TRPCError({code:"FORBIDDEN",message:"Equipe fora da organização autorizada."});
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    if (input.vehicleId !== undefined) {
      // Lock the actual vehicle before relying on its current availability.
      const [vehicle] = await tx.select({active:vehicles.active,status:vehicles.status})
        .from(vehicles).where(eq(vehicles.id,input.vehicleId)).limit(1).for("update");
      if (input.expectedTenantId !== undefined) {
        const [vehicleScope] = await tx.select({organizationId:vehicleTenantScopes.organizationId})
          .from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId,input.vehicleId)).limit(1).for("update");
        if (vehicleScope?.organizationId !== input.expectedTenantId)
          throw new TRPCError({code:"FORBIDDEN",message:"Viatura fora da organização autorizada."});
      }
      if (!vehicle?.active || vehicle.status !== "operacional")
        throw new TRPCError({code:"CONFLICT",message:"Viatura indisponível para despacho. Atualize os dados."});
    }
    if (!team.active || team.status === "indisponivel")
      throw new TRPCError({code:"CONFLICT",message:"Equipe indisponível para despacho. Atualize os dados."});
    assertExpectedIncidentStatusRevision(before.statusRevision, input.expectedStatusRevision);
    if (before.status !== "triagem" && before.status !== "aguardando_despacho")
      throw new TRPCError({code:"CONFLICT",message:"Ocorrência alterada antes do despacho. Atualize os dados."});
    // The incident lock serializes redispatch and keeps the predecessor
    // stable for the historical audit reference.
    const [previousAssignment]=await tx.select({id:incidentAssignments.id,teamId:incidentAssignments.teamId})
      .from(incidentAssignments).where(eq(incidentAssignments.incidentId,input.incidentId))
      .orderBy(desc(incidentAssignments.createdAt),desc(incidentAssignments.id)).limit(1).for("update");
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    const now = new Date();
    const [assignment] = await tx.insert(incidentAssignments).values({
      incidentId: input.incidentId,
      teamId: input.teamId,
      vehicleId: input.vehicleId ?? null,
      dispatchedByUserId: input.actorUserId,
      estimatedArrivalMinutes: input.estimatedArrivalMinutes ?? null,
      status: "pendente",
      dispatchedAt: now,
    }).$returningId();
    await tx.update(incidents).set({ assignedTeamId: input.teamId, assignedVehicleId: input.vehicleId ?? null, responsibleAgentId: null, ownershipClaimRequired: false, status: "despachada", statusRevision: sql`${incidents.statusRevision} + 1`, dispatchedAt: now }).where(eq(incidents.id, input.incidentId));
    await tx.update(teams).set({ status: "em_deslocamento" }).where(eq(teams.id, input.teamId));
    const after = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1))[0];
    if (!after) throw new Error("Falha ao registrar despacho.");
    await tx.insert(incidentEvents).values({
      incidentId: after.id,
      actorUserId: input.actorUserId,
      teamId: input.teamId,
      eventType: "team_dispatched",
      previousStatus: before.status,
      nextStatus: after.status,
      message: `Equipe ${team.code} designada para atendimento.`,
      metadata: { vehicleId: input.vehicleId ?? null, estimatedArrivalMinutes: input.estimatedArrivalMinutes ?? null,
        ...(previousAssignment?{previousAssignmentId:previousAssignment.id,previousTeamId:previousAssignment.teamId}:{}) },
    });
    await tx.insert(auditLogs).values({ resourceType: "incident", resourceId: after.id, action: "team_assigned", actorUserId: input.actorUserId, beforeData: snapshotIncident(before), afterData: snapshotIncident(after) });
    await tx.insert(auditLogs).values({
      resourceType: "assignment",
      resourceId: assignment.id,
      action: "create",
      actorUserId: input.actorUserId,
      beforeData: null,
      afterData: { incidentId: input.incidentId, teamId: input.teamId, vehicleId: input.vehicleId ?? null, status: "pendente",
        ...(previousAssignment?{previousAssignmentId:previousAssignment.id,previousTeamId:previousAssignment.teamId}:{}) },
    });
    return after;
  });
}

export async function respondToAssignment(input: { incidentId: number; teamId: number; actorUserId: number; accepted: boolean; note?: string; expectedStatusRevision?: number; expectedTenantId?: number; expectedActor?: IncidentWriteActorSnapshot; session: LocalSessionIdentity }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // Guard the actual write boundary, not just the earlier tRPC read.
    // User and session rows are locked in a consistent order until commit.
    const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    assertOwnTeam(liveActor,input.teamId);
    const scope=await lockMutationPermission(tx,liveActor,"occurrences.transition",input);
    const before = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
    if (!before) throw new TRPCError({code:"NOT_FOUND",message:"Ocorrência não encontrada."});
    await assertIncidentWriteTenant(tx,input.incidentId,input.expectedTenantId);
    assertCanReadIncident(liveActor,before);
    const team=await assertIncidentWriteTeam(tx,input.teamId,input.expectedTenantId);
    // Do not expose a revision conflict or assignment state to a revoked scope.
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    // A refusal followed by a new dispatch to the same team can return to
    // "despachada" (ABA). Check the observed revision under the incident lock
    // before selecting or modifying the latest assignment.
    assertExpectedIncidentStatusRevision(before.statusRevision, input.expectedStatusRevision);
    const assignment = (await tx.select().from(incidentAssignments).where(and(eq(incidentAssignments.incidentId, input.incidentId), eq(incidentAssignments.teamId, input.teamId))).orderBy(desc(incidentAssignments.createdAt), desc(incidentAssignments.id)).limit(1).for("update"))[0];
    if (!assignment || assignment.status !== "pendente") throw new Error("Não há despacho pendente para esta equipe.");
    if (before.status !== "despachada" || before.assignedTeamId !== input.teamId) throw new Error("O despacho foi alterado. Atualize os dados da equipe.");
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    const now = new Date();
    const nextStatus: IncidentStatus = input.accepted ? "aceita" : "aguardando_despacho";
    await tx.update(incidentAssignments).set({ status: input.accepted ? "aceita" : "recusada", claimedByUserId: input.accepted ? input.actorUserId : null, acceptedAt: input.accepted ? now : null, declinedAt: input.accepted ? null : now, responseNote: input.note ?? null }).where(eq(incidentAssignments.id, assignment.id));
    await tx.update(incidents).set({ status: nextStatus, statusRevision: sql`${incidents.statusRevision} + 1`, acceptedAt: input.accepted ? now : null, assignedTeamId: input.accepted ? input.teamId : null, assignedVehicleId: input.accepted ? before.assignedVehicleId : null, responsibleAgentId: input.accepted ? input.actorUserId : null, ownershipClaimRequired: false }).where(eq(incidents.id, input.incidentId));
    await tx.update(teams).set({ status: input.accepted ? "em_deslocamento" : "disponivel" }).where(eq(teams.id, input.teamId));
    const after = (await tx.select().from(incidents).where(eq(incidents.id, input.incidentId)).limit(1))[0];
    if (!after) throw new Error("Falha ao responder despacho.");
    await tx.insert(incidentEvents).values({ incidentId: after.id, actorUserId: input.actorUserId, teamId: input.teamId, eventType: input.accepted ? "dispatch_accepted" : "dispatch_declined", previousStatus: before.status, nextStatus: after.status, message: input.accepted ? "Despacho aceito pela equipe." : `Despacho recusado. ${input.note ?? ""}`.trim() });
    await tx.insert(auditLogs).values({ resourceType: "incident", resourceId: after.id, action: input.accepted ? "assignment_accepted" : "assignment_declined", actorUserId: input.actorUserId, beforeData: snapshotIncident(before), afterData: snapshotIncident(after) });
    await tx.insert(auditLogs).values({
      resourceType: "assignment",
      resourceId: assignment.id,
      action: input.accepted ? "accept" : "decline",
      actorUserId: input.actorUserId,
      beforeData: { status: "pendente", responseNote: null },
      afterData: { status: input.accepted ? "aceita" : "recusada", claimedByUserId: input.accepted ? input.actorUserId : null, responseNote: input.note ?? null },
    });
    return after;
  });
}

/** Change only the individual holder; the team's assignment, vehicle and incident status stay intact. */
export async function changeIncidentOwnership(input: {
  operation: IncidentOwnershipInput;
  actorUserId: number;
  expectedTenantId: number;
  expectedActor: IncidentWriteActorSnapshot;
  session: LocalSessionIdentity;
}) {
  const operation = incidentOwnershipInput.parse(input.operation);
  if (!Number.isSafeInteger(input.expectedTenantId) || input.expectedTenantId <= 0)
    throw new TRPCError({code:"FORBIDDEN",message:"Empresa autorizada obrigatória."});
  const db = await requireDb();
  return db.transaction(async tx => {
    // Lock both user rows in ascending ID order before sessions, grants and incident.
    const ids = operation.action === "redistribute"
      ? [...new Set([input.actorUserId, operation.targetAgentId])].sort((a,b)=>a-b)
      : [input.actorUserId];
    const lockedUsers = await tx.select({id:users.id,active:users.active,openId:users.openId,
      role:users.role,operationalRole:users.operationalRole,teamId:users.teamId})
      .from(users).where(inArray(users.id,ids)).orderBy(users.id).for("update");
    const actor = lockedUsers.find(user=>user.id===input.actorUserId);
    await assertOperationalSessionAtWriteBoundary({
      identity:input.session, actorUserId:input.actorUserId, lockUser:async()=>actor,
      lockSession:async()=>(await tx.select({userId:localAuthSessions.userId,expiresAt:localAuthSessions.expiresAt,
        revokedAt:localAuthSessions.revokedAt}).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(input.session.jti))).limit(1).for("update"))[0],
    });
    const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
    assertOwnershipRole(liveActor.operationalRole,operation.action);
    const {getLockedMutationPermission,assertLockedMutationTarget}=await import("./accessControl");
    const scope=await getLockedMutationPermission(tx,liveActor,ownershipPermission(operation.action),"incidents.changeOwnership");
    const before=(await tx.select().from(incidents).where(eq(incidents.id,operation.incidentId)).limit(1).for("update"))[0];
    if(!before)throw new TRPCError({code:"NOT_FOUND",message:"Ocorrência não encontrada."});
    await assertIncidentWriteTenant(tx,before.id,input.expectedTenantId);
    assertCanReadIncident(liveActor,before);
    if(before.assignedTeamId===null)throw new TRPCError({code:"CONFLICT",message:"Ocorrência sem equipe designada."});
    const team=await assertIncidentWriteTeam(tx,before.assignedTeamId,input.expectedTenantId);
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    if(operation.action!=="redistribute")assertOwnTeam(liveActor,team.id);
    // Lock the latest assignment irrespective of status; revoked/cancelled
    // assignments cannot be claimed, released, or redistributed.
    const [assignment]=await tx.select().from(incidentAssignments)
      .where(and(eq(incidentAssignments.incidentId,before.id),eq(incidentAssignments.teamId,team.id)))
      .orderBy(desc(incidentAssignments.createdAt),desc(incidentAssignments.id)).limit(1).for("update");
    if(!assignment || assignment.status!=="aceita")
      throw new TRPCError({code:"FORBIDDEN",message:"Despacho sem atribuição aceita."});
    assertExpectedIncidentStatusRevision(before.statusRevision,operation.expectedStatusRevision);
    const decision=decideIncidentOwnership(operation,liveActor.id,before);
    if(operation.action==="claim" && assignment.claimedByUserId!==null && assignment.claimedByUserId!==liveActor.id)
      throw new TRPCError({code:"CONFLICT",message:"O atendimento já possui um responsável."});
    if(operation.action==="release" && assignment.claimedByUserId!==null && assignment.claimedByUserId!==liveActor.id)
      throw new TRPCError({code:"FORBIDDEN",message:"Somente o responsável atual pode devolver o atendimento."});
    if(operation.action==="redistribute"){
      const target=lockedUsers.find(user=>user.id===operation.targetAgentId);
      if(!target?.active||target.operationalRole!=="agente"||target.teamId!==team.id)
        throw new TRPCError({code:"FORBIDDEN",message:"Agente de destino indisponível ou fora da equipe."});
      const targetScope=await getLockedMutationPermission(tx,target,"occurrences.transition","incidents.changeOwnership");
      assertLockedMutationTarget(targetScope,team,input.expectedTenantId);
    }
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    const now = new Date();
    await tx.update(incidents).set({responsibleAgentId:decision.responsibleAgentId,
      ownershipClaimRequired:decision.ownershipClaimRequired,statusRevision:sql`${incidents.statusRevision} + 1`})
      .where(eq(incidents.id,before.id));
    await tx.update(incidentAssignments).set({claimedByUserId:decision.responsibleAgentId,updatedAt:now})
      .where(eq(incidentAssignments.id,assignment.id));
    const [after]=await tx.select().from(incidents).where(eq(incidents.id,before.id)).limit(1);
    if(!after)throw new Error("Falha ao registrar posse.");
    await tx.insert(incidentEvents).values({incidentId:before.id,actorUserId:liveActor.id,teamId:team.id,
      eventType:decision.action,previousStatus:before.status,nextStatus:after.status,
      message:operation.reason,metadata:{previousResponsibleAgentId:before.responsibleAgentId,responsibleAgentId:after.responsibleAgentId,assignmentId:assignment.id}});
    await tx.insert(auditLogs).values({resourceType:"incident",resourceId:before.id,action:decision.action,
      actorUserId:liveActor.id,beforeData:snapshotIncident(before),afterData:{...snapshotIncident(after),reason:operation.reason}});
    await tx.insert(auditLogs).values({resourceType:"assignment",resourceId:assignment.id,action:decision.action,
      actorUserId:liveActor.id,
      beforeData:{incidentId:before.id,teamId:team.id,status:assignment.status,claimedByUserId:assignment.claimedByUserId},
      afterData:{incidentId:before.id,teamId:team.id,status:assignment.status,claimedByUserId:decision.responsibleAgentId,reason:operation.reason}});
    return after;
  });
}

/**
 * The current team position must only advance in time. Enforce this in the
 * UPDATE predicate so overlapping requests cannot overwrite a newer GPS fix.
 * Historical points are still appended to teamLocations for reconciliation.
 */
export function teamLocationAdvancePredicate(teamId: number, capturedAt: Date) {
  return and(
    eq(teams.id, teamId),
    or(isNull(teams.lastLocationAt), lt(teams.lastLocationAt, capturedAt)),
  );
}

type GpsIncidentAuthorization = { incidentId: number; assignmentId: number; organizationId: number; statusRevision: number };
type ActiveGpsIncident = {
  incidentId: number; organizationId: number | null; statusRevision: number;
  responsibleAgentId: number | null; ownershipClaimRequired: boolean;
};

// Lock every candidate for the team before applying owner/tenant filters.
// Filtering first would hide competing dispatches or missing tenant scopes.
function activeGpsIncidentRows(tx: MutationTx, teamId: number) {
  return tx.select({
    incidentId: incidents.id,
    organizationId: incidentTenantScopes.organizationId,
    statusRevision: incidents.statusRevision,
    responsibleAgentId: incidents.responsibleAgentId,
    ownershipClaimRequired: incidents.ownershipClaimRequired,
  }).from(incidents)
    .leftJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
    .where(and(
      eq(incidents.assignedTeamId, teamId),
      inArray(incidents.status, ["aceita", "em_atendimento", "pausada"]),
    ))
    .orderBy(incidents.id).limit(2).for("update");
}

export function decideGpsIncidentAuthorization(rows: ActiveGpsIncident[], actorUserId: number, expectedTenantId?: number) {
  if (rows.length === 0) throw new TRPCError({ code: "FORBIDDEN", message: "O agente não possui ocorrência ativa sob sua responsabilidade." });
  if (rows.length !== 1) throw new TRPCError({ code: "CONFLICT", message: "Há mais de uma ocorrência ativa para a equipe. Atualize a posse antes de registrar a localização." });
  const row=rows[0];
  if (row.responsibleAgentId!==actorUserId || row.ownershipClaimRequired!==false ||
      row.organizationId===null || (expectedTenantId!==undefined && row.organizationId!==expectedTenantId))
    throw new TRPCError({code:"FORBIDDEN",message:"O agente não possui ocorrência ativa sob sua responsabilidade."});
  return {...row,organizationId:row.organizationId};
}

export function decideLatestGpsAssignment(latest: {id:number;status:string} | undefined): number {
  if (!latest || latest.status!=="aceita")
    throw new TRPCError({code:"FORBIDDEN",message:"Despacho sem atribuição aceita."});
  return latest.id;
}

/** Update the actor request quota using an already-open transaction. */
async function gpsRequestQuotaAllowed(tx:any,actorUserId:number):Promise<boolean>{
  // The unique actor row serializes independent application processes.
  // The no-op upsert also handles the first-request race atomically.
  await tx.insert(gpsActorRequestQuotas).values({actorUserId})
    .onDuplicateKeyUpdate({set:{actorUserId}});
  const [quota]=await tx.select({
    requestCount:gpsActorRequestQuotas.requestCount,
    expired:sql<number>`CASE WHEN TIMESTAMPADD(SECOND, ${GPS_REQUEST_WINDOW_SECONDS}, ${gpsActorRequestQuotas.windowStartedAt}) <= CURRENT_TIMESTAMP(3) THEN 1 ELSE 0 END`,
  }).from(gpsActorRequestQuotas).where(eq(gpsActorRequestQuotas.actorUserId,actorUserId)).limit(1).for("update");
  if(!quota)throw Error("Reserva de requisição GPS indisponível.");
  if(Number(quota.expired)===1){
    await tx.update(gpsActorRequestQuotas).set({windowStartedAt:sql`CURRENT_TIMESTAMP(3)`,requestCount:1})
      .where(eq(gpsActorRequestQuotas.actorUserId,actorUserId));
    return true;
  }
  if(quota.requestCount>=GPS_MAX_REQUESTS_PER_WINDOW)return false;
  await tx.update(gpsActorRequestQuotas).set({requestCount:quota.requestCount+1})
    .where(eq(gpsActorRequestQuotas.actorUserId,actorUserId));
  return true;
}

/** Admission for authenticated, schema-valid GPS HTTP mutations. */
export async function assertGpsRequestQuota(actorUserId:number):Promise<void>{
  const db=await requireDb();
  const allowed=await db.transaction(tx=>gpsRequestQuotaAllowed(tx,actorUserId));
  if(!allowed)throw new TRPCError({code:"TOO_MANY_REQUESTS",message:"Limite de requisições GPS atingido. Aguarde e tente novamente."});
}

/** Reserve cluster capacity in a short independent transaction. The singleton
 * row lock serializes replicas; the database clock is sampled after locking.
 * A lost commit response or crashed replica forfeits the grant, never refunds.
 */
export async function reserveGpsClusterIngress(requested:number):Promise<GpsClusterLease>{
  const {limit,windowSeconds}=GPS_CLUSTER_INGRESS_POLICY;
  if(!Number.isSafeInteger(requested)||requested<=0||requested>limit)throw Error("Invalid GPS cluster reservation");
  const db=await requireDb();
  return db.transaction(async tx=>{
    await tx.insert(gpsClusterIngressQuota).values({id:1}).onDuplicateKeyUpdate({set:{id:1}});
    const [row]=await tx.select({
      reservedCount:gpsClusterIngressQuota.reservedCount,
      remainingMs:sql<number>`TIMESTAMPDIFF(MICROSECOND, CURRENT_TIMESTAMP(3), TIMESTAMPADD(SECOND, ${windowSeconds}, ${gpsClusterIngressQuota.windowStartedAt})) DIV 1000`,
    }).from(gpsClusterIngressQuota).where(eq(gpsClusterIngressQuota.id,1)).limit(1).for("update");
    if(!row)throw Error("GPS cluster quota unavailable");
    const remainingMs=Number(row.remainingMs);
    if(!Number.isSafeInteger(remainingMs)||!Number.isSafeInteger(row.reservedCount)||row.reservedCount<0)
      throw Error("Invalid GPS cluster quota");
    if(remainingMs<=0){
      await tx.update(gpsClusterIngressQuota).set({windowStartedAt:sql`CURRENT_TIMESTAMP(3)`,reservedCount:requested})
        .where(eq(gpsClusterIngressQuota.id,1));
      return {granted:requested,remainingMs:windowSeconds*1000};
    }
    const granted=Math.min(requested,Math.max(0,limit-row.reservedCount));
    if(granted)await tx.update(gpsClusterIngressQuota).set({reservedCount:row.reservedCount+granted})
      .where(eq(gpsClusterIngressQuota.id,1));
    return {granted,remainingMs:Math.min(remainingMs,windowSeconds*1000)};
  });
}

export async function recordTeamLocation(input: { teamId: number; userId: number; latitude: number; longitude: number; accuracyMeters?: number; speedMetersPerSecond?: number; headingDegrees?: number; capturedAt: Date; captureId?: string; sequence?: number; deviceId?: string; session: LocalSessionIdentity; expectedTenantId?: number; expectedActor?: IncidentWriteActorSnapshot }) {
  const db = await requireDb();
  async function authorize(tx:MutationTx) {
    // Recheck the authenticated actor under the same user -> session lock
    // order used by logout, profile replacement and incident writes.
    const actor = (await tx.select({
      id: users.id, active: users.active, openId: users.openId, role: users.role, operationalRole: users.operationalRole, teamId: users.teamId,
    }).from(users).where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.userId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    if (!actor) throw new TRPCError({code:"FORBIDDEN",message:"Agente não autorizado."});
    assertIncidentWriteActor(actor,input.expectedActor);
    assertOwnTeam(actor,input.teamId);
    const scope=await lockMutationPermission(tx,actor,"occurrences.transition",input);
    // Resolve the current individual dispatch before quota, replay lookup or
    // any GPS write. Team membership alone is not an authorization boundary.
    const preTeamDispatch = decideGpsIncidentAuthorization(await activeGpsIncidentRows(tx,input.teamId),input.userId,input.expectedTenantId);
    const team = (await tx.select({id:teams.id,active:teams.active,organizationId:teams.organizationId,organizationalUnitId:teams.organizationalUnitId})
      .from(teams).where(eq(teams.id,input.teamId)).limit(1).for("update"))[0];
    if (!team?.active || (input.expectedTenantId !== undefined && team.organizationId !== input.expectedTenantId))
      throw new TRPCError({code:"FORBIDDEN",message:"Equipe inativa ou fora da organização autorizada."});
    // Scope and expiration must be checked before any idempotency lookup,
    // including retries of a known capture after a role or unit changed.
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    const dispatch = decideGpsIncidentAuthorization(await activeGpsIncidentRows(tx,input.teamId),input.userId,input.expectedTenantId);
    if (dispatch.incidentId !== preTeamDispatch.incidentId || dispatch.organizationId !== preTeamDispatch.organizationId || dispatch.statusRevision !== preTeamDispatch.statusRevision)
      throw new TRPCError({code:"CONFLICT",message:"A ocorrência responsável foi alterada durante a captura GPS."});
    if (team.organizationId!==dispatch.organizationId)
      throw new TRPCError({code:"FORBIDDEN",message:"O agente não possui ocorrência ativa sob sua responsabilidade."});
    // The latest assignment is authoritative regardless of status. An old
    // accepted row must never resurrect a withdrawn/superseded dispatch,
    // and claimedByUserId must match the responsible agent (fail-closed).
    const [latestAssignment]=await tx.select({
      id:incidentAssignments.id,status:incidentAssignments.status,
      claimedByUserId:incidentAssignments.claimedByUserId,
    }).from(incidentAssignments).where(and(eq(incidentAssignments.incidentId,dispatch.incidentId),
      eq(incidentAssignments.teamId,input.teamId)))
      .orderBy(desc(incidentAssignments.createdAt),desc(incidentAssignments.id)).limit(1).for("update");
    const assignmentId = decideLatestGpsAssignment(latestAssignment);
    assertIncidentClaimOwner(input.userId,latestAssignment?.claimedByUserId,"Somente o agente responsável pelo despacho pode transmitir localização operacional.");
    const ownership: GpsIncidentAuthorization={
      incidentId:dispatch.incidentId,assignmentId,
      organizationId:dispatch.organizationId,statusRevision:dispatch.statusRevision,
    };
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    // A capture can become stale while waiting for a database lock.
    assertRecentTeamLocation(input.capturedAt);
    assertAcceptableTeamLocationAccuracy(input.accuracyMeters);
    return {scope,team,ownership};
  }

  // Charge only after locked authorization, but commit independently of the
  // GPS persistence transaction: conflicts, write quota and rollbacks must
  // not undo admission. Never open a nested database transaction while
  // holding the user lock (the quota row references that same user).
  const admitted=await db.transaction(async tx=>{
    const authorized=await authorize(tx);
    if(!await gpsRequestQuotaAllowed(tx,input.userId))
      throw new TRPCError({code:"TOO_MANY_REQUESTS",message:"Limite de requisições GPS atingido. Aguarde e tente novamente."});
    return authorized.ownership;
  });

  await db.transaction(async tx=>{
    // Reacquire the full authorization boundary: logout, tenant/role/team
    // changes or redistribution between these transactions must deny writes.
    // The monotonic incident revision detects ABA even if the same agent,
    // incident and team assignment are restored before the write.
    const {scope,team,ownership}=await authorize(tx);
    if(ownership.incidentId!==admitted.incidentId ||
      ownership.assignmentId!==admitted.assignmentId ||
      ownership.organizationId!==admitted.organizationId ||
      ownership.statusRevision!==admitted.statusRevision)
      throw new TRPCError({code:"CONFLICT",message:"A ocorrência responsável foi alterada durante a captura GPS."});
    // Match the UUID payload and TIMESTAMP(3) for both history and the map.
    const capturedAt=new Date(input.capturedAt.getTime());
    if(input.captureId!==undefined && (typeof input.captureId!=="string" || !GPS_CAPTURE_ID_RE.test(input.captureId)))
      throw new TRPCError({code:"BAD_REQUEST",message:"Identificador da captura GPS inválido."});
    const captureId=input.captureId??null;
    const capturePayloadHash=captureId===null?null:gpsCapturePayloadHash(input);
    let sequenceInput: ReturnType<typeof parseLocationSequence>;
    try{sequenceInput=parseLocationSequence(input);}catch{
      throw new TRPCError({code:"BAD_REQUEST",message:"Sequência GPS inválida."});
    }
    // Retain the organization of the original capture, even after team reassignment.
    const captureScopeOrgId=team.organizationId??0;
    const fix={
      captureId,capturePayloadHash,captureScopeOrgId:captureId===null?null:captureScopeOrgId,
      teamId:input.teamId,userId:input.userId,
      latitude:input.latitude.toFixed(7),longitude:input.longitude.toFixed(7),
      accuracyMeters:input.accuracyMeters?.toFixed(2)??null,
      speedMetersPerSecond:input.speedMetersPerSecond?.toFixed(2)??null,
      headingDegrees:input.headingDegrees?.toFixed(2)??null,capturedAt,
    };
    // A server-verified session, not a request-selected session or device, owns
    // the stream. Lock order remains actor -> session -> scope -> incident -> team -> dispatch ownership -> receipts.
    const stream={sessionHash:hashLocalSessionId(input.session.jti),organizationId:captureScopeOrgId,teamId:input.teamId};
    const receiptScope=and(eq(teamLocationSequenceReceipts.sessionHash,stream.sessionHash),
      eq(teamLocationSequenceReceipts.organizationId,stream.organizationId),
      eq(teamLocationSequenceReceipts.teamId,stream.teamId));
    const [latest]=await tx.select().from(teamLocationSequenceReceipts).where(receiptScope)
      .orderBy(desc(teamLocationSequenceReceipts.sequence)).limit(1).for("update");
    const existing=sequenceInput?(await tx.select().from(teamLocationSequenceReceipts)
      .where(and(receiptScope,eq(teamLocationSequenceReceipts.captureId,sequenceInput.captureId)))
      .limit(1).for("update"))[0]:undefined;
    const decision=decideLocationSequence(sequenceInput,capturePayloadHash,latest,existing);
    if(decision!=="write"){
      await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
      assertRecentTeamLocation(input.capturedAt);
      if(decision==="replay")return;
      throw new TRPCError({code:"CONFLICT",message:"Sequência GPS fora do escopo ou não monotônica."});
    }
    // The team row lock above serializes all writers for the team. Null-safe
    // SQL comparisons also match absent optional measurements. Neither a
    // replay nor a late result may append duplicate history/audit.
    if(captureId!==null){
      // Look up the actor/team UUID independent of its historical tenant. A
      // team transferred to a new organization must not turn an old UUID into
      // a new write. The locked team serializes these checks across instances.
      // Detect legacy duplicates too; never choose an arbitrary tenant row.
      const previous=await tx.select({payloadHash:teamLocations.capturePayloadHash,scopeOrgId:teamLocations.captureScopeOrgId}).from(teamLocations)
        .where(and(eq(teamLocations.teamId,fix.teamId),eq(teamLocations.userId,fix.userId),eq(teamLocations.captureId,captureId))).limit(2).for("update");
      if(previous.length){
        await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
        assertRecentTeamLocation(input.capturedAt);
        if(sequenceInput||previous.length!==1||previous[0].scopeOrgId!==captureScopeOrgId||previous[0].payloadHash!==capturePayloadHash)
          throw new TRPCError({code:"CONFLICT",message:"Identificador GPS já utilizado para outra captura."});
        return;
      }
    } else {
      // Legacy callers cannot supply a precise ID, so retain tuple deduplication.
      const [duplicate]=await tx.select({id:teamLocations.id}).from(teamLocations)
      .where(and(eq(teamLocations.teamId,fix.teamId),eq(teamLocations.userId,fix.userId),
        eq(teamLocations.capturedAt,capturedAt),eq(teamLocations.latitude,fix.latitude),
        eq(teamLocations.longitude,fix.longitude),
        sql`${teamLocations.accuracyMeters} <=> ${fix.accuracyMeters}`,
        sql`${teamLocations.speedMetersPerSecond} <=> ${fix.speedMetersPerSecond}`,
        sql`${teamLocations.headingDegrees} <=> ${fix.headingDegrees}`)).limit(1).for("update");
      if(duplicate){
        await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
        assertRecentTeamLocation(input.capturedAt);
        return;
      }
    }
    // Even a duplicate lookup can wait behind a database lock.
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    assertRecentTeamLocation(input.capturedAt);
    // Bound new durable writes (legacy and sequenced), after exact replay
    // resolution, using server receipt time rather than client-controlled GPS
    // timestamps. The actor row lock above serializes every session/node for
    // this actor. A current locking read sees prior committed writes under RR.
    const recentWrites=await tx.select({id:teamLocations.id}).from(teamLocations)
      .where(and(eq(teamLocations.userId,input.userId),
        gte(teamLocations.receivedAt,sql`TIMESTAMPADD(SECOND, ${-GPS_WRITE_WINDOW_SECONDS}, CURRENT_TIMESTAMP(3))`)))
      .limit(GPS_MAX_WRITES_PER_WINDOW).for("update");
    if(recentWrites.length>=GPS_MAX_WRITES_PER_WINDOW)
      throw new TRPCError({code:"TOO_MANY_REQUESTS",message:"Limite de gravações GPS atingido. Aguarde e tente novamente."});
    // Recheck freshness/authorization after the locking quota read.
    await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session);
    assertRecentTeamLocation(input.capturedAt);
    await tx.insert(teamLocations).values(fix);
    if(sequenceInput&&capturePayloadHash)await tx.insert(teamLocationSequenceReceipts).values({
      ...stream,...sequenceInput,payloadHash:capturePayloadHash,
    });
    await tx.update(teams).set({lastLatitude:fix.latitude,lastLongitude:fix.longitude,lastLocationAt:capturedAt})
      .where(teamLocationAdvancePredicate(input.teamId,capturedAt));
    const { incidentId, assignmentId } = ownership;
    await tx.insert(auditLogs).values({ resourceType: "team", resourceId: input.teamId, action: "location_received", actorUserId: input.userId, beforeData: null, afterData: { locationStored: true, capturedAt: capturedAt.toISOString(), incidentId, assignmentId } });
  });
}

const evidenceFileTypes = {
  "image/jpeg": { extension: "jpg", matches: (bytes: Buffer) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  "image/png": { extension: "png", matches: (bytes: Buffer) => bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/webp": { extension: "webp", matches: (bytes: Buffer) => bytes.length >= 12 && bytes.subarray(0, 4).equals(Buffer.from("RIFF")) && bytes.subarray(8, 12).equals(Buffer.from("WEBP")) },
  "application/pdf": { extension: "pdf", matches: (bytes: Buffer) => bytes.length >= 5 && bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) },
} as const;

export const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;
export type EvidenceContentType = keyof typeof evidenceFileTypes;

const profilePhotoFileTypes = {
  "image/jpeg": evidenceFileTypes["image/jpeg"],
  "image/png": evidenceFileTypes["image/png"],
  "image/webp": evidenceFileTypes["image/webp"],
} as const;

export const MAX_PROFILE_PHOTO_BYTES = 2 * 1024 * 1024;
export type ProfilePhotoContentType = keyof typeof profilePhotoFileTypes;

function evidenceFilename(name: string, extension: string) {
  const stem = name.trim().replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 100) || "evidencia";
  return `${stem}.${extension}`;
}

export function decodeEvidenceBase64(input: { dataBase64: string; contentType: string }) {
  const type = evidenceFileTypes[input.contentType as EvidenceContentType];
  if (!type) throw new Error("São aceitas somente imagens JPEG, PNG, WEBP ou documentos PDF.");
  const normalized = input.dataBase64.replace(/\s/g, "");
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) throw new Error("O conteúdo do anexo é inválido.");
  const bytes = Buffer.from(normalized, "base64");
  if (!bytes.length || bytes.length > MAX_EVIDENCE_BYTES) throw new Error("Cada evidência deve ter no máximo 8 MB.");
  if (!type.matches(bytes)) throw new Error("O conteúdo do arquivo não corresponde ao tipo declarado.");
  return { bytes, extension: type.extension };
}

export function decodeProfilePhotoBase64(input: { dataBase64: string; contentType: string }) {
  const type = profilePhotoFileTypes[input.contentType as ProfilePhotoContentType];
  if (!type) throw new Error("A foto de perfil deve ser uma imagem JPEG, PNG ou WEBP.");
  const normalized = input.dataBase64.replace(/\s/g, "");
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) throw new Error("O conteúdo da foto de perfil é inválido.");
  const bytes = Buffer.from(normalized, "base64");
  if (!bytes.length || bytes.length > MAX_PROFILE_PHOTO_BYTES) throw new Error("A foto de perfil deve ter no máximo 2 MB.");
  if (!type.matches(bytes)) throw new Error("O conteúdo da foto não corresponde ao tipo declarado.");
  return { bytes, extension: type.extension };
}

export async function getOwnProfilePhoto(userId: number) {
  const db = await requireDb();
  const profile = (await db.select({ storageKey: userProfiles.avatarStorageKey, contentType: userProfiles.avatarContentType, updatedAt: userProfiles.avatarUpdatedAt }).from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1))[0];
  if (!profile?.storageKey) return null;
  return { contentType: profile.contentType, updatedAt: profile.updatedAt, url: (await storageGet(profile.storageKey)).url };
}

export async function uploadUserProfilePhoto(input: { userId: number; actorUserId: number; fileName: string; contentType: string; dataBase64: string }, authorization: GlobalUserAdministrationAuthorization) {
  const { bytes, extension } = decodeProfilePhotoBase64(input);
  const contentSha256 = createHash("sha256").update(bytes).digest("hex");
  const byteSize = bytes.length;
  const db = await requireDb();
  const attemptId = randomUUID();
  const storageKey = `profile-photos/${input.userId}/${attemptId}.${extension}`;
  const validate = async (tx: MutationTx) => {
    const check = await lockGlobalUserAdministration(tx, input.actorUserId, authorization, ["users.edit"], input.userId);
    const user = (await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    if (!user) throw new TRPCError({ code: "NOT_FOUND", message: "Usuário não encontrado." });
    await check();
    return check;
  };
  // A committed reservation exists before I/O, so crashes do not lose the key.
  await db.transaction(async tx => {
    await validate(tx);
    await tx.insert(profilePhotoUploadAttempts).values({
      attemptId, storageKey, userId: input.userId, actorUserId: input.actorUserId, contentSha256, byteSize,
    });
  });
  try {
    return await db.transaction(async tx => {
      const check = await validate(tx);
      const [reservation] = await tx.select().from(profilePhotoUploadAttempts)
        .where(eq(profilePhotoUploadAttempts.attemptId, attemptId)).limit(1).for("update");
      if (!reservation || reservation.state !== "reserved" || reservation.storageKey !== storageKey ||
          reservation.userId !== input.userId || reservation.actorUserId !== input.actorUserId ||
          reservation.contentSha256 !== contentSha256 || reservation.byteSize !== byteSize)
        throw new Error("Reserva de foto inválida.");
      const before = (await tx.select({ storageKey: userProfiles.avatarStorageKey, contentType: userProfiles.avatarContentType, updatedAt: userProfiles.avatarUpdatedAt }).from(userProfiles).where(eq(userProfiles.userId, input.userId)).limit(1).for("update"))[0];
      await check();
      const stored = await storagePutReservedProfilePhoto(storageKey, bytes, input.contentType, AbortSignal.timeout(15_000));
      if (stored.key !== storageKey) throw new Error("Chave de foto divergente da reserva.");
      await check();
      const photoPatch = { userId: input.userId, avatarStorageKey: storageKey, avatarContentType: input.contentType, avatarUpdatedAt: new Date() };
      await tx.insert(userProfiles).values(photoPatch).onDuplicateKeyUpdate({ set: photoPatch });
      await tx.update(profilePhotoUploadAttempts).set({ state: "committed" }).where(eq(profilePhotoUploadAttempts.attemptId, attemptId));
      await tx.insert(auditLogs).values({
        resourceType: "user", resourceId: input.userId, action: "profile_photo_updated", actorUserId: input.actorUserId,
        beforeData: { hasProfilePhoto: Boolean(before?.storageKey), contentType: before?.contentType ?? null, updatedAt: before?.updatedAt?.toISOString() ?? null },
        afterData: { hasProfilePhoto: true, contentType: input.contentType, byteSize: bytes.length, storagePersisted: true, updatedAt: photoPatch.avatarUpdatedAt.toISOString() },
      });
      return { contentType: input.contentType, byteSize: bytes.length, updatedAt: photoPatch.avatarUpdatedAt, url: stored.url };
    });
  } catch (error) {
    // An ambiguous commit must not relabel a committed reservation.
    // If this best-effort write also fails, stale reserved rows remain visible.
    try {
      await db.update(profilePhotoUploadAttempts).set({ state: "cleanup_required" })
        .where(and(eq(profilePhotoUploadAttempts.attemptId, attemptId), eq(profilePhotoUploadAttempts.state, "reserved")));
    } catch { /* preserve the original failure and durable reservation */ }
    throw error;
  }
}

/** Read-only reconciliation inventory; never issues signed URLs or deletes
 * objects. Only rows without a live profile reference are eligible. */
export async function listProfilePhotoReconciliationCandidates(input: {
  page: number; pageSize: number; now?: Date;
}) {
  if (!Number.isSafeInteger(input.page) || input.page < 1 || input.page > 10000 ||
      !Number.isSafeInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 100)
    throw new Error("Paginação de conciliação inválida.");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Data de conciliação inválida.");
  const cutoff = new Date(now.getTime() - EVIDENCE_RESERVATION_STALE_MINUTES * 60_000);
  const db = await requireDb();
  const referenceExists = sql`EXISTS (SELECT 1 FROM user_profiles AS up WHERE up.avatar_storage_key = profile_photo_upload_attempts.storage_key)`;
  const pending = and(sql`NOT (${referenceExists})`, or(
    eq(profilePhotoUploadAttempts.state, "cleanup_required"),
    eq(profilePhotoUploadAttempts.state, "committed"),
    and(eq(profilePhotoUploadAttempts.state, "reserved"), lt(profilePhotoUploadAttempts.updatedAt, cutoff)),
  ));
  return db.transaction(async tx => {
    const items = await tx.select({ attemptId: profilePhotoUploadAttempts.attemptId,
      userId: profilePhotoUploadAttempts.userId, actorUserId: profilePhotoUploadAttempts.actorUserId,
      state: profilePhotoUploadAttempts.state, createdAt: profilePhotoUploadAttempts.createdAt,
      updatedAt: profilePhotoUploadAttempts.updatedAt }).from(profilePhotoUploadAttempts)
      .where(pending).orderBy(profilePhotoUploadAttempts.updatedAt, profilePhotoUploadAttempts.attemptId)
      .limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const [total] = await tx.select({ total: count() }).from(profilePhotoUploadAttempts).where(pending);
    return { items, total: Number(total?.total ?? 0), page: input.page, pageSize: input.pageSize };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function listIncidentEvidence(incidentId: number) {
  const db = await requireDb();
  const rows = await db.select({ evidence: incidentEvidence, uploadedByName: users.name }).from(incidentEvidence).leftJoin(users, eq(users.id, incidentEvidence.uploadedByUserId)).where(eq(incidentEvidence.incidentId, incidentId)).orderBy(desc(incidentEvidence.createdAt));
  return Promise.all(rows.map(async row => ({ id: row.evidence.id, fileName: row.evidence.fileName, contentType: row.evidence.contentType, byteSize: row.evidence.byteSize, description: row.evidence.description, uploadedByUserId: row.evidence.uploadedByUserId, uploadedByName: row.uploadedByName, createdAt: row.evidence.createdAt, url: (await storageGet(row.evidence.storageKey)).url })));
}

export type EvidenceDownloadReference = {
  id: number; incidentId: number; fileName: string; contentType: string; byteSize: number;
};

type ProfilePhotoIntegrity = {
  attemptId: string | null;
  expected: { digest: string; byteSize: number } | null;
};

export type ProfilePhotoDownloadReference = {
  ownerUserId: number; contentType: string | null; updatedAt: Date | null;
  integrity: ProfilePhotoIntegrity;
};

/** The durable reservation binds expected bytes to the exact, immutable
 * upload key. Missing metadata on historical photos stays legacy; an
 * ambiguous, incomplete or uncommitted reservation never authorizes a read. */
async function inspectProfilePhotoIntegrity(
  db: Pick<Awaited<ReturnType<typeof requireDb>>, "select">,
  storageKey: string, ownerUserId: number, lock = false,
): Promise<ProfilePhotoIntegrity | null> {
  const query = db.select({
    attemptId: profilePhotoUploadAttempts.attemptId, storageKey: profilePhotoUploadAttempts.storageKey,
    userId: profilePhotoUploadAttempts.userId, state: profilePhotoUploadAttempts.state,
    digest: profilePhotoUploadAttempts.contentSha256, byteSize: profilePhotoUploadAttempts.byteSize,
  }).from(profilePhotoUploadAttempts).where(eq(profilePhotoUploadAttempts.storageKey, storageKey)).limit(2);
  const rows = await (lock ? query.for("share") : query);
  if (rows.length === 0) return { attemptId: null, expected: null };
  const row = rows[0];
  if (rows.length !== 1 || !row || row.storageKey !== storageKey ||
      row.userId !== ownerUserId || row.state !== "committed") return null;
  if (row.digest === null && row.byteSize === null) return { attemptId: row.attemptId, expected: null };
  if (row.digest === null || !/^[a-f0-9]{64}$/.test(row.digest) ||
      row.byteSize === null || !Number.isSafeInteger(row.byteSize) ||
      row.byteSize <= 0 || row.byteSize > MAX_PROFILE_PHOTO_BYTES) return null;
  return { attemptId: row.attemptId, expected: { digest: row.digest, byteSize: row.byteSize } };
}

export type StoredObjectAuthorization =
  | { kind: "incident_evidence"; organizationId: number; incident: typeof incidents.$inferSelect; evidence: EvidenceDownloadReference }
  | ({ kind: "profile_photo" } & ProfilePhotoDownloadReference);

/**
 * Resolve a private storage key back to the resource that owns it. Signed URLs
 * must only be issued after the caller has been authorized for this resource.
 */
export async function getStoredObjectAuthorization(storageKey: string): Promise<StoredObjectAuthorization | null> {
  const db = await requireDb();
  const evidence = await db
    .select({ incident: incidents, organizationId: incidentTenantScopes.organizationId, evidence: { id: incidentEvidence.id, incidentId: incidentEvidence.incidentId,
      fileName: incidentEvidence.fileName, contentType: incidentEvidence.contentType, byteSize: incidentEvidence.byteSize } })
    .from(incidentEvidence)
    .innerJoin(incidents, eq(incidentEvidence.incidentId, incidents.id))
    .leftJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
    .where(eq(incidentEvidence.storageKey, storageKey))
    .limit(2);
  if (evidence.length > 1) return null;
  if (evidence[0]) {
    // Do not infer ownership from a mutable team or fall back to a photo
    // when historical evidence exists without an explicit tenant mapping.
    const { organizationId, ...reference } = evidence[0];
    if (organizationId === null || !Number.isSafeInteger(organizationId) || organizationId <= 0) return null;
    return { kind: "incident_evidence", organizationId, ...reference };
  }

  const profiles = await db
    .select({ ownerUserId: userProfiles.userId, storageKey: userProfiles.avatarStorageKey,
      contentType: userProfiles.avatarContentType, updatedAt: userProfiles.avatarUpdatedAt })
    .from(userProfiles)
    .where(eq(userProfiles.avatarStorageKey, storageKey))
    .limit(2);
  // Storage names are case-sensitive even when a MySQL collation is not.
  // Ambiguous/aliased references must never authorize an arbitrary first row.
  const profile = profiles[0];
  if (profiles.length !== 1 || !profile || profile.storageKey !== storageKey) return null;
  const integrity = await inspectProfilePhotoIntegrity(db, storageKey, profile.ownerUserId);
  if (!integrity) return null;
  return { kind: "profile_photo", ownerUserId: profile.ownerUserId,
    contentType: profile.contentType, updatedAt: profile.updatedAt, integrity };
}

/** Own-profile reads remain independent of tenant/grants, but the live
 * account, session and exact photo reference must still authorize release
 * after provider I/O. Never lock database rows across the network GET. */
export async function revalidateProfilePhotoDownload(input: {
  storageKey: string; session: LocalSessionIdentity; profile: ProfilePhotoDownloadReference;
}): Promise<void> {
  const db = await requireDb();
  const deny = () => new TRPCError({code:"FORBIDDEN",message:"Storage object unavailable"});
  await db.transaction(async tx => {
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.profile.ownerUserId,
      lockUser: async () => (await tx.select({id:users.id,active:users.active}).from(users)
        .where(eq(users.id,input.profile.ownerUserId)).limit(1).for("share"))[0],
      lockSession: async () => (await tx.select({
        userId:localAuthSessions.userId,expiresAt:localAuthSessions.expiresAt,revokedAt:localAuthSessions.revokedAt,
      }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(input.session.jti)))
        .limit(1).for("share"))[0],
    });
    // The same key must not have become incident evidence during the GET.
    const evidence = await tx.select({id:incidentEvidence.id}).from(incidentEvidence)
      .where(eq(incidentEvidence.storageKey,input.storageKey)).limit(1).for("share");
    if (evidence.length) throw deny();
    const refs = await tx.select({ownerUserId:userProfiles.userId,storageKey:userProfiles.avatarStorageKey,
      contentType:userProfiles.avatarContentType,updatedAt:userProfiles.avatarUpdatedAt})
      .from(userProfiles).where(eq(userProfiles.avatarStorageKey,input.storageKey)).limit(2).for("share");
    const ref = refs[0];
    if (refs.length !== 1 || !ref || ref.storageKey !== input.storageKey ||
        ref.ownerUserId !== input.profile.ownerUserId || ref.contentType !== input.profile.contentType ||
        ref.updatedAt?.getTime() !== input.profile.updatedAt?.getTime()) throw deny();
    const integrity = await inspectProfilePhotoIntegrity(tx, input.storageKey, input.profile.ownerUserId, true);
    if (!integrity || integrity.attemptId !== input.profile.integrity.attemptId ||
        integrity.expected?.digest !== input.profile.integrity.expected?.digest ||
        integrity.expected?.byteSize !== input.profile.integrity.expected?.byteSize) throw deny();
    if (input.session.expiresAt.getTime() <= Date.now())
      throw new TRPCError({code:"UNAUTHORIZED",message:"Sessão expirada."});
  });
}

/** Require a matching immutable upload event and audit record. Never derive
 * the expected digest from the object being downloaded. Legacy evidence with
 * no recorded digest requires controlled reconciliation before verified reads. */
export async function getIncidentEvidenceDownloadDigest(ref: EvidenceDownloadReference): Promise<string | null> {
  const db = await requireDb();
  return db.transaction(async tx => (await inspectEvidenceIntegrity(tx,ref)).digest,
    { isolationLevel:"repeatable read", accessMode:"read only" });
}

async function inspectEvidenceIntegrity(db: Pick<Awaited<ReturnType<typeof requireDb>>, "select">, ref: EvidenceDownloadReference, lock = false) {
  const auditQuery = db.select({ data: auditLogs.afterData }).from(auditLogs)
    .where(and(eq(auditLogs.resourceType, "incident_evidence"), eq(auditLogs.resourceId, ref.id),
      eq(auditLogs.action, "create"))).limit(2);
  const eventQuery = db.select({ data: incidentEvents.metadata }).from(incidentEvents)
    .where(and(eq(incidentEvents.incidentId, ref.incidentId), eq(incidentEvents.eventType, "evidence_added"),
      sql`JSON_EXTRACT(${incidentEvents.metadata}, '$.evidenceId') = ${ref.id}`)).limit(2);
  const [audit, events] = await Promise.all([
    lock ? auditQuery.for("share") : auditQuery,
    lock ? eventQuery.for("share") : eventQuery,
  ]);
  return classifyEvidenceIntegrity(ref,audit.map(x=>x.data),events.map(x=>x.data));
}

/** Final, current authorization after the remote GET, before releasing any
 * verified bytes. No DB lock is held during provider I/O. The transaction
 * establishes a single authorization point against logout, RBAC and resource
 * changes; lock order follows the operational write boundary. */
export async function revalidateIncidentEvidenceDownload(input: {
  storageKey: string;
  session: LocalSessionIdentity;
  actorUserId: number;
  organizationId: number;
  evidence: EvidenceDownloadReference;
  digest: string;
}): Promise<boolean> {
  const db = await requireDb();
  const deny = () => new TRPCError({code:"FORBIDDEN",message:"Storage object unavailable"});
  return db.transaction(async tx => {
    let currentUser: User | undefined;
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => {
        currentUser = (await tx.select().from(users).where(eq(users.id,input.actorUserId)).limit(1).for("share"))[0];
        return currentUser;
      },
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt, revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(input.session.jti)))
        .limit(1).for("share"))[0],
    });
    if (!currentUser) throw deny();
    const {getLockedMutationPermission,assertLockedMutationTarget,hasBaseSuperAdministratorAccess} = await import("./accessControl");
    const scope = await getLockedMutationPermission(tx,currentUser,"occurrences.view");
    const [incident] = await tx.select().from(incidents).where(eq(incidents.id,input.evidence.incidentId)).limit(1).for("share");
    if (!incident) throw deny();
    const [mapping] = await tx.select({organizationId:incidentTenantScopes.organizationId})
      .from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId,incident.id)).limit(1).for("share");
    // Do not follow tenant transfers or a key repointed to another evidence,
    // even if the new target would independently be accessible to this user.
    if (mapping?.organizationId !== input.organizationId) throw deny();
    const refs = await tx.select({id:incidentEvidence.id,incidentId:incidentEvidence.incidentId,
      fileName:incidentEvidence.fileName,contentType:incidentEvidence.contentType,byteSize:incidentEvidence.byteSize})
      .from(incidentEvidence).where(eq(incidentEvidence.storageKey,input.storageKey)).limit(2).for("share");
    const ref = refs[0];
    if (refs.length !== 1 || !ref || ref.id !== input.evidence.id || ref.incidentId !== incident.id ||
        ref.fileName !== input.evidence.fileName || ref.contentType !== input.evidence.contentType ||
        ref.byteSize !== input.evidence.byteSize) throw deny();
    assertCanReadIncident(currentUser,incident);
    const teamById = async (id:number) => (await tx.select({id:teams.id,organizationId:teams.organizationId,
      organizationalUnitId:teams.organizationalUnitId}).from(teams).where(eq(teams.id,id)).limit(1).for("share"))[0];
    const team = incident.assignedTeamId ? await teamById(incident.assignedTeamId) : undefined;
    if (incident.assignedTeamId && !team) throw deny();
    const [organization] = await tx.select({active:organizations.active}).from(organizations)
      .where(eq(organizations.id,input.organizationId)).limit(1).for("share");
    if (!organization?.active) throw deny();
    // Managed grants prove tenant membership via their target scope. Legacy
    // users need the same base-global or current team tenant membership as
    // requireActiveTenant, including for historical unassigned incidents.
    if (!scope.usesDynamicRoles && !hasBaseSuperAdministratorAccess(currentUser,ENV.ownerOpenId)) {
      const ownTeam = currentUser.teamId === team?.id ? team :
        currentUser.teamId ? await teamById(currentUser.teamId) : undefined;
      if (ownTeam?.organizationId !== input.organizationId) throw deny();
    }
    const integrity = await inspectEvidenceIntegrity(tx,ref,true);
    // Time can advance while waiting on the evidence/organization/audit locks.
    if (input.session.expiresAt.getTime() <= Date.now()) throw new TRPCError({code:"UNAUTHORIZED",message:"Sessão expirada."});
    assertLockedMutationTarget(scope,team,input.organizationId);
    return integrity.digest === input.digest;
  });
}

/** Bounded, read-only keyset scan. It does not sign, fetch, backfill or modify
 * objects or historical records. The caller must enforce Super Administrator. */
export async function listEvidenceIntegrityReview(input:{afterId:number;pageSize:number}) {
  if(!Number.isSafeInteger(input.afterId)||input.afterId<0||
     !Number.isSafeInteger(input.pageSize)||input.pageSize<1||input.pageSize>50)
    throw new Error("Paginação de integridade inválida.");
  const db=await requireDb();
  return db.transaction(async tx=>{
    const refs=await tx.select({id:incidentEvidence.id,incidentId:incidentEvidence.incidentId,
      fileName:incidentEvidence.fileName,contentType:incidentEvidence.contentType,byteSize:incidentEvidence.byteSize})
      .from(incidentEvidence).where(sql`${incidentEvidence.id} > ${input.afterId}`)
      .orderBy(incidentEvidence.id).limit(input.pageSize+1);
    const rows=[];
    for(const ref of refs.slice(0,input.pageSize)){
      const {reason}=await inspectEvidenceIntegrity(tx,ref);
      rows.push({id:ref.id,incidentId:ref.incidentId,reason,
        requiresManualReview:reason!=="matching_historical_digest"});
    }
    return {rows,nextAfterId:refs.length>input.pageSize?rows[rows.length-1].id:null,
      metadataOnly:true as const};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

export async function addIncidentEvidence(input: {
  incidentId: number;
  actorUserId: number;
  teamId: number;
  fileName: string;
  contentType: string;
  description?: string | null;
  dataBase64: string;
  session: LocalSessionIdentity;
  expectedTenantId?: number;
}) {
  const { bytes, extension } = decodeEvidenceBase64(input);
  // Record the digest of the exact uploaded bytes, not a file name or URL.
  const contentSha256 = createHash("sha256").update(bytes).digest("hex");
  const fileName = evidenceFilename(input.fileName, extension);
  const attemptId = randomUUID();
  const storageKey = `incident-evidence/${input.incidentId}/${input.actorUserId}/${attemptId}-${fileName}`;
  const db = await requireDb();

  // Two transaction boundaries are intentional: (1) durable reservation BEFORE
  // the external upload, (2) publish evidence/events/audit only AFTER upload.
  // A crash in between leaves a discoverable reservation, not an invisible blob.
  const checkWriteBoundary = async (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    expectedTenantId: number | undefined = input.expectedTenantId,
  ) => {
    let currentUser: typeof users.$inferSelect | undefined;
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => {
        currentUser = (await tx.select().from(users)
          .where(eq(users.id, input.actorUserId)).limit(1).for("update"))[0];
        return currentUser;
      },
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId,
        expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    if (!currentUser) throw new TRPCError({code:"FORBIDDEN",message:"Acesso operacional revogado."});
    // Keep the same actor -> session -> grants -> incident -> team ordering
    // as other operational writes. No grant or row lock spans the remote PUT.
    // Re-read the real permission and the QA route fence in BOTH phases.
    const { getLockedMutationPermission } = await import("./accessControl");
    const scope = await getLockedMutationPermission(tx, currentUser, "occurrences.view", "incidents.evidence.upload");
    const currentIncident = (await tx.select().from(incidents)
      .where(eq(incidents.id, input.incidentId)).limit(1).for("update"))[0];
    if (!currentIncident) throw new Error("Ocorrência não encontrada.");
    if (currentUser.teamId !== input.teamId)
      throw new TRPCError({code:"FORBIDDEN",message:"A equipe do agente foi alterada. Entre novamente."});
    assertCanAddIncidentEvidence(currentUser, currentIncident);
    // Never accept an unscoped write (including older callers that omitted
    // expectedTenantId): the canonical incident mapping is authoritative.
    const [mapping] = await tx.select({ organizationId: incidentTenantScopes.organizationId })
      .from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, input.incidentId))
      .limit(1).for("update");
    if (!mapping || !Number.isSafeInteger(mapping.organizationId) || mapping.organizationId <= 0 ||
        (expectedTenantId !== undefined && mapping.organizationId !== expectedTenantId))
      throw new TRPCError({code:"FORBIDDEN",message:"A ocorrência não pertence ao tenant autorizado."});
    const tenantId = mapping.organizationId;
    const team = await assertIncidentWriteTeam(tx, input.teamId, tenantId);
    await assertMutationTarget(tx, scope, team, tenantId, input.session);
    const [assignment]=await tx.select({id:incidentAssignments.id,status:incidentAssignments.status,claimedByUserId:incidentAssignments.claimedByUserId})
      .from(incidentAssignments)
      .where(and(eq(incidentAssignments.incidentId,input.incidentId),eq(incidentAssignments.teamId,input.teamId)))
      .orderBy(desc(incidentAssignments.createdAt),desc(incidentAssignments.id)).limit(1).for("update");
    if(assignment?.status!=="aceita")
      throw new TRPCError({code:"FORBIDDEN",message:"Despacho sem atribuição aceita."});
    assertIncidentClaimOwner(input.actorUserId,assignment.claimedByUserId,"Somente o agente responsável pelo despacho pode anexar evidências.");
    await assertMutationTarget(tx, scope, team, tenantId, input.session);
    return { scope, team, tenantId, assignmentId:assignment.id };
  };

  const reservedDispatch = await db.transaction(async tx => {
    const authorization = await checkWriteBoundary(tx);
    await tx.insert(incidentEvidenceUploadAttempts).values({
      attemptId, storageKey, incidentId: input.incidentId,
      actorUserId: input.actorUserId, teamId: input.teamId,
      state: "reserved",
    });
    return {tenantId:authorization.tenantId,assignmentId:authorization.assignmentId};
  });

  try {
    const stored = await storagePutReservedIncidentEvidence(storageKey, bytes, input.contentType);
    if (stored.key !== storageKey) throw new Error("Divergência na chave reservada do objeto.");

    return await db.transaction(async tx => {
      // Keep the original tenant even if the caller omitted an explicit
      // selector and the incident/team ownership changes during the PUT.
      const authorization = await checkWriteBoundary(tx, reservedDispatch.tenantId);
      // A new acceptance by the same agent after release is still a new
      // dispatch. Never publish a reservation under a different assignment.
      if(authorization.assignmentId!==reservedDispatch.assignmentId)
        throw new TRPCError({code:"FORBIDDEN",message:"A atribuição do despacho mudou durante o envio da evidência."});
      const [reservation] = await tx.select().from(incidentEvidenceUploadAttempts)
        .where(eq(incidentEvidenceUploadAttempts.attemptId, attemptId)).limit(1).for("update");
      if (!reservation || reservation.state !== "reserved" ||
          reservation.storageKey !== storageKey || reservation.incidentId !== input.incidentId ||
          reservation.actorUserId !== input.actorUserId || reservation.teamId !== input.teamId)
        throw new Error("Reserva de evidência inválida.");
      // A wait on the reservation row must not extend a grant/session expiry.
      await assertMutationTarget(tx, authorization.scope, authorization.team, authorization.tenantId, input.session);
      const [created] = await tx.insert(incidentEvidence).values({
        incidentId: input.incidentId,
        storageKey,
        fileName,
        contentType: input.contentType,
        byteSize: bytes.length,
        description: input.description?.trim() || null,
        uploadedByUserId: input.actorUserId,
      }).$returningId();
      const metadata = {
        evidenceId: created.id,
        fileName,
        contentType: input.contentType,
        byteSize: bytes.length,
        contentSha256,
        description: input.description?.trim() || null,
      };
      await tx.insert(incidentEvents).values({
        incidentId: input.incidentId,
        actorUserId: input.actorUserId,
        teamId: input.teamId,
        eventType: "evidence_added",
        message: `Evidência adicionada: ${fileName}`,
        metadata,
      });
      await tx.insert(auditLogs).values({
        resourceType: "incident_evidence",
        resourceId: created.id,
        action: "create",
        actorUserId: input.actorUserId,
        beforeData: null,
        afterData: { incidentId: input.incidentId, ...metadata, storagePersisted: true },
      });
      await tx.update(incidentEvidenceUploadAttempts)
        .set({ state: "committed", evidenceId: created.id })
        .where(and(
          eq(incidentEvidenceUploadAttempts.attemptId, attemptId),
          eq(incidentEvidenceUploadAttempts.state, "reserved"),
        ));
      return {
        id: created.id, fileName, contentType: input.contentType,
        byteSize: bytes.length, description: input.description?.trim() || null,
        createdAt: new Date(), url: stored.url,
      };
    });
  } catch (error) {
    // Never discard the reservation even if the storage provider or DB fails.
    // This is a reconciliation signal, NOT a claim that remote deletion occurred.
    // If DB is temporarily unavailable the original "reserved" row survives.
    await db.update(incidentEvidenceUploadAttempts)
      .set({ state: "cleanup_required" })
      .where(and(
        eq(incidentEvidenceUploadAttempts.attemptId, attemptId),
        eq(incidentEvidenceUploadAttempts.state, "reserved"),
      )).catch(() => {});
    throw error;
  }
}

export async function listTeams(teamId?: number) {
  const db = await requireDb();
  const where = teamId ? and(eq(teams.active, true), eq(teams.id, teamId)) : eq(teams.active, true);
  return db.select({ team: teams, vehiclePrefix: vehicles.prefix, vehicleType: vehicles.type, vehicleStatus: vehicles.status }).from(teams).leftJoin(vehicles, eq(vehicles.teamId, teams.id)).where(where).orderBy(teams.code);
}

type TeamWriteAuthorization = {
  teamId: number;
  actorUserId: number;
  session: LocalSessionIdentity;
  expectedActor: IncidentWriteActorSnapshot;
  expectedTenantId?: number;
};

// Acquire locks in the same order as GPS/incident/vehicle writes. The router
// authorization is only a snapshot; a logout, role replacement or tenant
// transfer can finish before the transaction obtains the team row.
async function lockAuthorizedTeamWrite(tx: MutationTx, input: TeamWriteAuthorization) {
  if (input.expectedTenantId !== undefined &&
      (!Number.isSafeInteger(input.expectedTenantId) || input.expectedTenantId <= 0))
    throw new TRPCError({ code: "BAD_REQUEST", message: "Empresa operacional inválida." });
  const [actor] = await tx.select({
    id: users.id, active: users.active, openId: users.openId, role: users.role,
    operationalRole: users.operationalRole, teamId: users.teamId,
  }).from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update");
  await assertOperationalSessionAtWriteBoundary({
    identity: input.session, actorUserId: input.actorUserId,
    lockUser: async () => actor,
    lockSession: async () => (await tx.select({
      userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
      revokedAt: localAuthSessions.revokedAt,
    }).from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
      .limit(1).for("update"))[0],
  });
  const liveActor = assertIncidentWriteActor(actor, input.expectedActor);
  if (liveActor.operationalRole === "agente") assertOwnTeam(liveActor, input.teamId);
  const { getLockedMutationPermission } = await import("./accessControl");
  const scope = await getLockedMutationPermission(tx, liveActor, "teams.manage");
  // The same locked row is used for authorization, state transition and audit.
  const [before] = await tx.select().from(teams).where(eq(teams.id, input.teamId)).limit(1).for("update");
  if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Equipe não encontrada." });
  await assertMutationTarget(tx, scope, before, input.expectedTenantId, input.session);
  return before;
}

export async function updateTeamStatus(input: TeamWriteAuthorization & { status: typeof teams.$inferInsert.status }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const before = await lockAuthorizedTeamWrite(tx, input);
    await tx.update(teams).set({ status: input.status }).where(eq(teams.id, input.teamId));
    await tx.insert(auditLogs).values({ resourceType: "team", resourceId: input.teamId, action: "status_updated", actorUserId: input.actorUserId, beforeData: { status: before.status }, afterData: { status: input.status } });
  });
}

export async function getOwnCurrentWorkShift(userId: number) {
  const db = await requireDb();
  return (
    await db
      .select()
      .from(workShiftSessions)
      .where(and(eq(workShiftSessions.userId, userId), inArray(workShiftSessions.status, ["active", "paused"])))
      .orderBy(desc(workShiftSessions.startedAt))
      .limit(1)
  )[0] ?? null;
}

export async function listOwnWorkShiftHistory(input: { userId: number; page: number; pageSize: number }) {
  const db = await requireDb();
  const where = eq(workShiftSessions.userId, input.userId);
  const [rows, totalRows] = await Promise.all([
    db
      .select()
      .from(workShiftSessions)
      .where(where)
      .orderBy(desc(workShiftSessions.startedAt))
      .limit(input.pageSize)
      .offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(workShiftSessions).where(where),
  ]);
  return { rows, total: Number(totalRows[0]?.total ?? 0) };
}

export async function controlOwnWorkShift(input: {
  tenantId?: number;
  userId: number;
  teamId: number | null;
  action: WorkShiftAction;
}) {
  const db = await requireDb();
  const pendingEvents: WorkShiftOperationalEvent[] = [];
  const result = await db.transaction(async tx => {
    const lockedUser = await tx
      .select({ id: users.id, active: users.active, teamId: users.teamId })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1)
      .for("update");
    if (!lockedUser[0]) throw new Error("Usuário não encontrado.");
    if (!lockedUser[0].active || lockedUser[0].teamId !== input.teamId) {
      throw new Error("Usuário inativo ou vínculo de equipe alterado.");
    }

    // Only publish for an explicitly supplied tenant verified against the locked team.
    if (input.tenantId !== undefined) {
      if (!Number.isSafeInteger(input.tenantId) || input.tenantId <= 0 || input.teamId === null) {
        throw new Error("Organização da jornada inválida.");
      }
      const [team] = await tx.select({ organizationId: teams.organizationId, active: teams.active })
        .from(teams).where(eq(teams.id, input.teamId)).limit(1).for("update");
      if (!team?.active || team.organizationId !== input.tenantId) {
        throw new Error("Equipe fora da organização ativa.");
      }
    }

    const store: WorkShiftStore = {
      async getOpenSession(userId) {
        const row = (
          await tx
            .select({
              id: workShiftSessions.id,
              startedAt: workShiftSessions.startedAt,
              pausedAt: workShiftSessions.pausedAt,
              endedAt: workShiftSessions.endedAt,
              status: workShiftSessions.status,
              pausedSeconds: workShiftSessions.pausedSeconds,
            })
            .from(workShiftSessions)
            .where(and(eq(workShiftSessions.userId, userId), inArray(workShiftSessions.status, ["active", "paused"])))
            .orderBy(desc(workShiftSessions.startedAt))
            .limit(1)
        )[0];
        if (!row) return null;
        if (row.status !== "active" && row.status !== "paused") {
          throw new Error("Estado aberto de jornada inválido.");
        }
        return { ...row, status: row.status };
      },
      async createSession(values) {
        const [record] = await tx.insert(workShiftSessions).values(values).$returningId();
        if (!record) throw new Error("Falha ao criar sessão de jornada.");
        return { id: record.id };
      },
      async updateSession(sessionId, patch) {
        await tx.update(workShiftSessions).set(patch).where(eq(workShiftSessions.id, sessionId));
      },
      async appendEvent(event) {
        await tx.insert(workShiftEvents).values(event);
      },
      async mirrorTeam(teamId, patch) {
        await tx.update(teams).set(patch).where(eq(teams.id, teamId));
      },
    };

    return executeOwnWorkShiftAction(store, input, undefined, async event => {
      pendingEvents.push(event);
    });
  });
  // The transaction promise resolves only after commit. Never publish on rollback.
  for (const event of pendingEvents) {
    try {
      await publishWorkShiftOperationalEvent(event);
    } catch {
      // Persistence already succeeded; do not report a failed transaction or retry the mutation.
      console.error("[work-shift] Post-commit event publication failed", { sessionId: event.sessionId, eventType: event.eventType });
    }
  }
  return result;
}

type OwnTeamHandoff = { actorUserId: number; teamId: number; tenantId: number };

async function requireOwnShiftTeam(db: Pick<Awaited<ReturnType<typeof requireDb>>, "select">, input: OwnTeamHandoff) {
  const team = (await db.select({ organizationId: teams.organizationId }).from(teams).where(eq(teams.id, input.teamId)).limit(1))[0];
  if (!team || team.organizationId !== input.tenantId) throw new Error("Equipe fora da organização ativa.");
}

export async function listOwnShiftHandoffCandidates(input: OwnTeamHandoff) {
  const db = await requireDb();
  await requireOwnShiftTeam(db, input);
  return db.select({ id: users.id, name: users.name }).from(users).where(and(
    eq(users.teamId, input.teamId), eq(users.active, true), ne(users.id, input.actorUserId),
  )).orderBy(users.id).limit(100);
}

export async function requestOwnShiftHandoff(input: OwnTeamHandoff & { recipientUserId: number; note: string }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    await requireOwnShiftTeam(tx, input);
    const session = (await tx.select({ id: workShiftSessions.id, status: workShiftSessions.status, teamId: workShiftSessions.teamId })
      .from(workShiftSessions).where(and(eq(workShiftSessions.userId, input.actorUserId),
        inArray(workShiftSessions.status, ["active", "paused"])))
      .orderBy(desc(workShiftSessions.startedAt)).limit(1).for("update"))[0] ?? null;
    const recipient = (await tx.select({ id: users.id, teamId: users.teamId, active: users.active })
      .from(users).where(eq(users.id, input.recipientUserId)).limit(1))[0] ?? null;
    const note = assertShiftHandoffRequest({ actorUserId: input.actorUserId, teamId: input.teamId, recipient, session, note: input.note });
    const [created] = await tx.insert(workShiftEvents).values({
      sessionId: session!.id, eventType: "handoff_requested",
      // MySQL TIMESTAMP(0) rounds fractional seconds; truncate to prevent future-dated requests.
      occurredAt: new Date(Math.floor(Date.now() / 1000) * 1000),
      actorUserId: input.actorUserId, reason: note,
      metadata: { recipientUserId: input.recipientUserId, teamId: input.teamId },
    }).$returningId();
    if (!created) throw new Error("Não foi possível registrar a passagem.");
    return { requestId: created.id, confirmed: false as const };
  });
}

export async function listOwnPendingShiftHandoffs(input: OwnTeamHandoff) {
  const db = await requireDb();
  await requireOwnShiftTeam(db, input);
  const since = new Date(Date.now() - HANDOFF_WINDOW_MS);
  const requests = await db.select({
    id: workShiftEvents.id, sessionId: workShiftEvents.sessionId, occurredAt: workShiftEvents.occurredAt,
    senderUserId: workShiftEvents.actorUserId, note: workShiftEvents.reason,
    metadata: workShiftEvents.metadata,
  }).from(workShiftEvents).innerJoin(workShiftSessions, eq(workShiftEvents.sessionId, workShiftSessions.id))
    .where(and(eq(workShiftSessions.teamId, input.teamId),
      eq(workShiftEvents.eventType, "handoff_requested"), gte(workShiftEvents.occurredAt, since)))
    .orderBy(desc(workShiftEvents.occurredAt)).limit(100);
  const mine = requests.filter(row => Number(row.metadata?.recipientUserId) === input.actorUserId &&
    Number(row.metadata?.teamId) === input.teamId);
  if (!mine.length) return [];
  const confirmations = await db.select({ metadata: workShiftEvents.metadata }).from(workShiftEvents)
    .where(and(eq(workShiftEvents.eventType, "handoff_confirmed"),
      inArray(workShiftEvents.sessionId, [...new Set(mine.map(row => row.sessionId))])));
  const confirmedIds = new Set(confirmations.map(row => Number(row.metadata?.handoffRequestId)));
  return mine.filter(row => !confirmedIds.has(row.id)).map(row => ({
    requestId: row.id, senderUserId: row.senderUserId, occurredAt: row.occurredAt, note: row.note,
  }));
}

export async function confirmOwnShiftHandoff(input: OwnTeamHandoff & { requestId: number }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    await requireOwnShiftTeam(tx, input);
    const request = (await tx.select({
      id: workShiftEvents.id, sessionId: workShiftEvents.sessionId, occurredAt: workShiftEvents.occurredAt,
      eventType: workShiftEvents.eventType, metadata: workShiftEvents.metadata,
      sessionTeamId: workShiftSessions.teamId,
    }).from(workShiftEvents).innerJoin(workShiftSessions, eq(workShiftEvents.sessionId, workShiftSessions.id))
      .where(eq(workShiftEvents.id, input.requestId)).limit(1).for("update"))[0];
    const confirmations = request ? await tx.select({ id: workShiftEvents.id }).from(workShiftEvents)
      .where(and(eq(workShiftEvents.sessionId, request.sessionId), eq(workShiftEvents.eventType, "handoff_confirmed"),
        sql`JSON_EXTRACT(${workShiftEvents.metadata}, '$.handoffRequestId') = ${input.requestId}`)).limit(1).for("update") : [];
    const validatedRequest = request?.eventType === "handoff_requested" && request.sessionTeamId === input.teamId
      ? { recipientUserId: Number(request.metadata?.recipientUserId), teamId: Number(request.metadata?.teamId), occurredAt: request.occurredAt }
      : null;
    assertShiftHandoffConfirmation({
      actorUserId: input.actorUserId, teamId: input.teamId, request: validatedRequest,
      now: new Date(), alreadyConfirmed: confirmations.length > 0,
    });
    const [saved] = await tx.insert(workShiftEvents).values({
      sessionId: request!.sessionId, eventType: "handoff_confirmed", occurredAt: new Date(),
      actorUserId: input.actorUserId, metadata: { handoffRequestId: input.requestId, teamId: input.teamId },
    }).$returningId();
    if (!saved) throw new Error("Falha ao registrar confirmação de plantão.");
    return { requestId: input.requestId, confirmed: true as const, confirmedAt: new Date() };
  });
}

export type TeamShiftAction = "start" | "pause" | "resume" | "end";

export function resolveTeamShiftAction(input: { startedAt: Date | null; pausedAt: Date | null; endedAt: Date | null; pausedTotalSeconds: number }, action: TeamShiftAction, now = new Date()) {
  const active = Boolean(input.startedAt && !input.endedAt);
  const paused = Boolean(active && input.pausedAt);
  const additionalPausedSeconds = (action === "resume" || action === "end") && input.pausedAt ? Math.floor((now.getTime() - input.pausedAt.getTime()) / 1000) : 0;
  const pausedTotalSeconds = Math.max(0, input.pausedTotalSeconds + additionalPausedSeconds);

  if (action === "start") {
    if (active) throw new Error("A jornada já está em andamento.");
    return { shiftStartedAt: now, shiftEndsAt: null, shiftPausedAt: null, shiftPausedTotalSeconds: 0 };
  }
  if (!active) throw new Error("Inicie a jornada antes de registrar esta ação.");
  if (action === "pause") {
    if (paused) throw new Error("A jornada já está em pausa.");
    return { shiftPausedAt: now };
  }
  if (action === "resume") {
    if (!paused) throw new Error("A jornada não está em pausa.");
    return { shiftPausedAt: null, shiftPausedTotalSeconds: pausedTotalSeconds };
  }
  return { shiftEndsAt: now, shiftPausedAt: null, shiftPausedTotalSeconds: pausedTotalSeconds };
}

export async function updateTeamShift(input: TeamWriteAuthorization & { action: TeamShiftAction }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const before = await lockAuthorizedTeamWrite(tx, input);
    const now = new Date();
    const patch = resolveTeamShiftAction({ startedAt: before.shiftStartedAt, pausedAt: before.shiftPausedAt, endedAt: before.shiftEndsAt, pausedTotalSeconds: before.shiftPausedTotalSeconds }, input.action, now);
    await tx.update(teams).set(patch).where(eq(teams.id, input.teamId));
    await tx.insert(auditLogs).values({
      resourceType: "team",
      resourceId: input.teamId,
      action: ({ start: "shift_started", pause: "shift_paused", resume: "shift_resumed", end: "shift_ended" } as const)[input.action],
      actorUserId: input.actorUserId,
      beforeData: { shiftStartedAt: before.shiftStartedAt?.toISOString() ?? null, shiftPausedAt: before.shiftPausedAt?.toISOString() ?? null, shiftEndsAt: before.shiftEndsAt?.toISOString() ?? null, shiftPausedTotalSeconds: before.shiftPausedTotalSeconds },
      afterData: { action: input.action, shiftStartedAt: patch.shiftStartedAt?.toISOString() ?? before.shiftStartedAt?.toISOString() ?? null, shiftPausedAt: patch.shiftPausedAt === null ? null : patch.shiftPausedAt?.toISOString() ?? before.shiftPausedAt?.toISOString() ?? null, shiftEndsAt: patch.shiftEndsAt === null ? null : patch.shiftEndsAt?.toISOString() ?? before.shiftEndsAt?.toISOString() ?? null, shiftPausedTotalSeconds: patch.shiftPausedTotalSeconds ?? before.shiftPausedTotalSeconds },
    });
  });
}

export async function getDashboardData(teamId?: number) {
  const db = await requireDb();
  const activeStatuses: IncidentStatus[] = ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada"];
  const incidentScope = teamId ? and(inArray(incidents.status, activeStatuses), eq(incidents.assignedTeamId, teamId)) : inArray(incidents.status, activeStatuses);
  const acceptedScope = teamId ? and(isNotNull(incidents.acceptedAt), eq(incidents.assignedTeamId, teamId)) : isNotNull(incidents.acceptedAt);
  const availabilityScope = teamId ? and(eq(teams.active, true), eq(teams.status, "disponivel"), eq(teams.id, teamId)) : and(eq(teams.active, true), eq(teams.status, "disponivel"));
  const [activeRows, availableRows, acceptedRows, queueRows] = await Promise.all([
    db.select({ total: count() }).from(incidents).where(incidentScope),
    db.select({ total: count() }).from(teams).where(availabilityScope),
    db.select({ createdAt: incidents.createdAt, acceptedAt: incidents.acceptedAt }).from(incidents).where(acceptedScope).limit(250),
    db.select().from(incidents).where(incidentScope).orderBy(desc(incidents.createdAt)).limit(24),
  ]);
  const averageResponseSeconds = acceptedRows.length ? Math.round(acceptedRows.reduce((total, row) => total + (row.acceptedAt!.getTime() - row.createdAt.getTime()) / 1000, 0) / acceptedRows.length) : null;
  const weight: Record<IncidentPriority, number> = { critica: 4, alta: 3, media: 2, baixa: 1 };
  return {
    activeIncidents: Number(activeRows[0]?.total ?? 0),
    availableTeams: Number(availableRows[0]?.total ?? 0),
    averageResponseSeconds,
    priorityQueue: queueRows.sort((a, b) => weight[b.priority] - weight[a.priority] || b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 8),
  };
}

export type OperationalReportInput = { startDate?: Date; endDate?: Date; teamId?: number };
type OperationalReportRow = { incident: typeof incidents.$inferSelect; teamCode: string | null; teamName: string | null };
const reportStatuses = ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada", "concluida", "cancelada"] as const;
const reportPriorities = ["baixa", "media", "alta", "critica"] as const;

function summarizeOperationalRows(rows: OperationalReportRow[]) {
  const activeStatuses: IncidentStatus[] = ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada"];
  const responseMinutes = rows.flatMap(({ incident }) => incident.acceptedAt ? [(incident.acceptedAt.getTime() - incident.createdAt.getTime()) / 60_000] : []);
  const resolutionMinutes = rows.flatMap(({ incident }) => incident.completedAt ? [(incident.completedAt.getTime() - incident.createdAt.getTime()) / 60_000] : []);
  const byStatus = Object.fromEntries(reportStatuses.map(status => [status, rows.filter(row => row.incident.status === status).length])) as Record<(typeof reportStatuses)[number], number>;
  const byPriority = Object.fromEntries(reportPriorities.map(priority => [priority, rows.filter(row => row.incident.priority === priority).length])) as Record<(typeof reportPriorities)[number], number>;
  const average = (values: number[]) => values.length ? Math.round((values.reduce((total, value) => total + value, 0) / values.length) * 10) / 10 : null;
  return { metrics: { total: rows.length, active: rows.filter(row => activeStatuses.includes(row.incident.status)).length, completed: byStatus.concluida, cancelled: byStatus.cancelada, criticalOrHigh: byPriority.critica + byPriority.alta, averageResponseMinutes: average(responseMinutes), averageResolutionMinutes: average(resolutionMinutes) }, byStatus, byPriority };
}

function compareMetric(current: number | null, previous: number | null) {
  if (current === null || previous === null) return null;
  const absolute = Math.round((current - previous) * 10) / 10;
  return { absolute, percentage: previous === 0 ? (current === 0 ? 0 : null) : Math.round((absolute / previous) * 1000) / 10 };
}

export async function getOperationalReport(input: OperationalReportInput) {
  if (input.startDate && input.endDate && input.startDate > input.endDate) throw new Error("O período inicial não pode ser posterior ao período final.");
  const db = await requireDb();
  const loadRows = async (range: OperationalReportInput): Promise<OperationalReportRow[]> => {
    const filters = [];
    if (range.startDate) filters.push(gte(incidents.createdAt, range.startDate));
    if (range.endDate) filters.push(lte(incidents.createdAt, range.endDate));
    if (range.teamId) filters.push(eq(incidents.assignedTeamId, range.teamId));
    return db.select({ incident: incidents, teamCode: teams.code, teamName: teams.name }).from(incidents).leftJoin(teams, eq(incidents.assignedTeamId, teams.id)).where(filters.length ? and(...filters) : undefined).orderBy(desc(incidents.createdAt));
  };
  const rows = await loadRows(input);
  const summary = summarizeOperationalRows(rows);
  const previousPeriod = input.startDate && input.endDate ? (() => {
    const duration = input.endDate.getTime() - input.startDate.getTime();
    const endDate = new Date(input.startDate.getTime() - 1);
    return { startDate: new Date(endDate.getTime() - duration), endDate, teamId: input.teamId };
  })() : null;
  const previousRows = previousPeriod ? await loadRows(previousPeriod) : null;
  const previous = previousRows ? summarizeOperationalRows(previousRows) : null;
  return {
    generatedAt: new Date(),
    filters: { startDate: input.startDate ?? null, endDate: input.endDate ?? null, teamId: input.teamId ?? null },
    metrics: summary.metrics,
    byStatus: summary.byStatus,
    byPriority: summary.byPriority,
    comparison: previous && previousPeriod ? { period: previousPeriod, metrics: previous.metrics, changes: { total: compareMetric(summary.metrics.total, previous.metrics.total), active: compareMetric(summary.metrics.active, previous.metrics.active), completed: compareMetric(summary.metrics.completed, previous.metrics.completed), averageResponseMinutes: compareMetric(summary.metrics.averageResponseMinutes, previous.metrics.averageResponseMinutes), averageResolutionMinutes: compareMetric(summary.metrics.averageResolutionMinutes, previous.metrics.averageResolutionMinutes) } } : null,
    records: rows.map(({ incident, teamCode, teamName }) => ({ code: incident.code, status: incident.status, priority: incident.priority, category: incident.category, teamCode: teamCode ?? null, teamName: teamName ?? null, createdAt: incident.createdAt, acceptedAt: incident.acceptedAt, completedAt: incident.completedAt })),
  };
}

export async function listDashboardSavedFilters(userId: number) {
  const db = await requireDb();
  return db.select().from(dashboardSavedFilters).where(eq(dashboardSavedFilters.userId, userId)).orderBy(desc(dashboardSavedFilters.isDefault), dashboardSavedFilters.name);
}

export async function saveDashboardFilter(input: { userId: number; name: string; startDate?: Date; endDate?: Date; teamId?: number; isDefault?: boolean }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    if (input.startDate && input.endDate && input.startDate > input.endDate) throw new Error("O período inicial não pode ser posterior ao período final.");
    if (input.isDefault) await tx.update(dashboardSavedFilters).set({ isDefault: false }).where(eq(dashboardSavedFilters.userId, input.userId));
    const values = { userId: input.userId, name: input.name.trim(), startDate: input.startDate ?? null, endDate: input.endDate ?? null, teamId: input.teamId ?? null, isDefault: input.isDefault ?? false };
    const before = (await tx.select().from(dashboardSavedFilters).where(and(eq(dashboardSavedFilters.userId, input.userId), eq(dashboardSavedFilters.name, values.name))).limit(1))[0] ?? null;
    if (before) await tx.update(dashboardSavedFilters).set(values).where(eq(dashboardSavedFilters.id, before.id));
    else await tx.insert(dashboardSavedFilters).values(values);
    const after = (await tx.select().from(dashboardSavedFilters).where(and(eq(dashboardSavedFilters.userId, input.userId), eq(dashboardSavedFilters.name, values.name))).limit(1))[0];
    await tx.insert(auditLogs).values({ resourceType: "dashboard_filter", resourceId: after?.id ?? 0, action: before ? "update" : "create", actorUserId: input.userId, beforeData: before ? { teamId: before.teamId, isDefault: before.isDefault } : null, afterData: { teamId: values.teamId, isDefault: values.isDefault, filterSaved: true } });
    return after;
  });
}

export async function deleteDashboardFilter(input: { userId: number; filterId: number }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const before = (await tx.select().from(dashboardSavedFilters).where(and(eq(dashboardSavedFilters.id, input.filterId), eq(dashboardSavedFilters.userId, input.userId))).limit(1))[0];
    if (!before) throw new Error("Filtro salvo não encontrado.");
    await tx.delete(dashboardSavedFilters).where(eq(dashboardSavedFilters.id, before.id));
    await tx.insert(auditLogs).values({ resourceType: "dashboard_filter", resourceId: before.id, action: "delete", actorUserId: input.userId, beforeData: { name: before.name, startDate: before.startDate?.toISOString() ?? null, endDate: before.endDate?.toISOString() ?? null, teamId: before.teamId, isDefault: before.isDefault }, afterData: null });
  });
}

export async function listHelpFavorites(userId: number) {
  const db = await requireDb();
  return db.select().from(helpFavorites).where(eq(helpFavorites.userId, userId)).orderBy(desc(helpFavorites.createdAt));
}

export async function addHelpFavorite(input: { userId: number; contentType: "manual" | "faq"; contentId: string }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const existing = (await tx.select().from(helpFavorites).where(and(eq(helpFavorites.userId, input.userId), eq(helpFavorites.contentType, input.contentType), eq(helpFavorites.contentId, input.contentId))).limit(1))[0];
    if (existing) return existing;
    const [created] = await tx.insert(helpFavorites).values({ userId: input.userId, contentType: input.contentType, contentId: input.contentId.trim() }).$returningId();
    const favorite = (await tx.select().from(helpFavorites).where(eq(helpFavorites.id, created.id)).limit(1))[0];
    await tx.insert(auditLogs).values({ resourceType: "help_favorite", resourceId: created.id, action: "create", actorUserId: input.userId, beforeData: null, afterData: { contentType: input.contentType, contentId: input.contentId.trim() } });
    return favorite;
  });
}

export async function removeHelpFavorite(input: { userId: number; contentType: "manual" | "faq"; contentId: string }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const existing = (await tx.select().from(helpFavorites).where(and(eq(helpFavorites.userId, input.userId), eq(helpFavorites.contentType, input.contentType), eq(helpFavorites.contentId, input.contentId))).limit(1))[0];
    if (!existing) return;
    await tx.delete(helpFavorites).where(eq(helpFavorites.id, existing.id));
    await tx.insert(auditLogs).values({ resourceType: "help_favorite", resourceId: existing.id, action: "delete", actorUserId: input.userId, beforeData: { contentType: existing.contentType, contentId: existing.contentId }, afterData: null });
  });
}

export async function listOwnFaqSuggestions(userId: number) {
  const db = await requireDb();
  return db.select().from(faqSuggestions).where(eq(faqSuggestions.userId, userId)).orderBy(desc(faqSuggestions.createdAt));
}

export async function createFaqSuggestion(input: { userId: number; question: string; detail?: string | null }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const values = { userId: input.userId, question: input.question.trim(), detail: input.detail?.trim() || null, status: "pendente" as const };
    const [created] = await tx.insert(faqSuggestions).values(values).$returningId();
    const suggestion = (await tx.select().from(faqSuggestions).where(eq(faqSuggestions.id, created.id)).limit(1))[0];
    await tx.insert(auditLogs).values({ resourceType: "faq_suggestion", resourceId: created.id, action: "create", actorUserId: input.userId, beforeData: null, afterData: { question: values.question, hasDetail: Boolean(values.detail), status: values.status } });
    return suggestion;
  });
}

export async function recordAlrtIncomingEvent(input: { envelope: { eventId: string; idempotencyKey: string; correlationId: string; source: { environment: string }; eventType: string; schemaVersion: string; data: { alert: { category: string; priority: "baixa" | "media" | "alta" | "critica"; description: string; address: string; latitude: number; longitude: number; reportedAt: string } } }; payloadDigest: string }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const byEvent = (await tx.select().from(alrtIncomingEvents).where(eq(alrtIncomingEvents.eventId, input.envelope.eventId)).limit(1))[0];
    const existing = byEvent ?? (await tx.select().from(alrtIncomingEvents).where(eq(alrtIncomingEvents.idempotencyKey, input.envelope.idempotencyKey)).limit(1))[0];
    if (existing) return { event: existing, duplicate: true };
    const alert = input.envelope.data.alert;
    const [created] = await tx.insert(alrtIncomingEvents).values({ eventId: input.envelope.eventId, idempotencyKey: input.envelope.idempotencyKey, correlationId: input.envelope.correlationId, sourceEnvironment: input.envelope.source.environment, eventType: input.envelope.eventType, schemaVersion: input.envelope.schemaVersion, category: alert.category, priority: alert.priority, description: alert.description, address: alert.address, latitude: String(alert.latitude), longitude: String(alert.longitude), reportedAt: new Date(alert.reportedAt), payloadDigest: input.payloadDigest, status: "recebido" }).$returningId();
    const event = (await tx.select().from(alrtIncomingEvents).where(eq(alrtIncomingEvents.id, created.id)).limit(1))[0];
    await tx.insert(auditLogs).values({ resourceType: "alrt_incoming_event", resourceId: created.id, action: "received", actorUserId: null, beforeData: null, afterData: { eventId: input.envelope.eventId, correlationId: input.envelope.correlationId, eventType: input.envelope.eventType, category: alert.category, priority: alert.priority, status: "recebido", payloadDigest: input.payloadDigest } });
    return { event, duplicate: false };
  });
}

type ExternalReviewSource = { id: number; correlationId: string; eventType: string; sourceEnvironment: string; category: string; priority: IncidentPriority; description: string; address: string; latitude: string | number; longitude: string | number; receivedAt?: Date };

function workflowPathHasNode(definition: WorkflowDefinition, sourceId: string, targetId: string) {
  const targetsBySource = new Map<string, string[]>();
  definition.edges.forEach(edge => targetsBySource.set(edge.source, [...(targetsBySource.get(edge.source) ?? []), edge.target]));
  const visited = new Set<string>();
  const queue = [sourceId];
  while (queue.length) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    if (current === targetId) return true;
    visited.add(current);
    (targetsBySource.get(current) ?? []).forEach(next => queue.push(next));
  }
  return false;
}

function resolveReviewValue(value: unknown, fallback: string, event: ExternalReviewSource) {
  const configured = typeof value === "string" ? value.trim() : "";
  const tokens: Record<string, string> = { "{{alert.category}}": event.category, "{{alert.priority}}": event.priority, "{{alert.description}}": event.description, "{{alert.address}}": event.address, "{{alert.latitude}}": String(event.latitude), "{{alert.longitude}}": String(event.longitude), "{{correlationId}}": event.correlationId };
  return configured && tokens[configured] !== undefined ? tokens[configured] : configured || fallback;
}

export function isExternalEventEligibleForReview(eventReceivedAt: Date | undefined, workflowPublishedAt: Date | null) {
  return !eventReceivedAt || !workflowPublishedAt || eventReceivedAt >= workflowPublishedAt;
}

export function resolveExternalReviewWorkflow(definitionValue: unknown, source: { system: "despacho_alrt"; eventType: string; environment: string }) {
  const definition = normalizeWorkflowDefinition(definitionValue);
  const trigger = definition.nodes.find(node => node.type === "trigger.external_data" && node.configuration.sourceApplication === source.system && node.configuration.eventType === source.eventType && node.configuration.environment === source.environment);
  if (!trigger) return null;
  const occurrence = definition.nodes.find(node => node.type === "occurrence.create" && node.configuration.creationMode === "revisao_obrigatoria" && workflowPathHasNode(definition, trigger.id, node.id));
  return occurrence ? { trigger, occurrence } : null;
}

export async function createExternalIncidentReviewFromEvent(event: ExternalReviewSource) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const existing = (await tx.select().from(externalIncidentReviews).where(eq(externalIncidentReviews.incomingEventId, event.id)).limit(1))[0];
    if (existing) return { review: existing, duplicate: true };
    const candidates = await tx.select({ workflow: workflows, version: workflowVersions }).from(workflows).innerJoin(workflowVersions, and(eq(workflowVersions.workflowId, workflows.id), eq(workflowVersions.version, workflows.currentVersion))).where(and(eq(workflows.active, true), eq(workflows.status, "publicado")));
    const match = candidates.map(candidate => ({ ...candidate, configuration: resolveExternalReviewWorkflow(candidate.version.definition, { system: "despacho_alrt", eventType: event.eventType, environment: event.sourceEnvironment }) })).find(candidate => candidate.configuration);
    if (!match?.configuration) return { review: null, duplicate: false };
    if (!isExternalEventEligibleForReview(event.receivedAt, match.workflow.publishedAt)) return { review: null, duplicate: false };
    const configuration = match.configuration.occurrence.configuration;
    const mappedPriority = resolveReviewValue(configuration.priority, event.priority, event);
    const priority: IncidentPriority = ["baixa", "media", "alta", "critica"].includes(mappedPriority) ? mappedPriority as IncidentPriority : event.priority;
    const [created] = await tx.insert(externalIncidentReviews).values({ incomingEventId: event.id, workflowId: match.workflow.id, workflowVersionId: match.version.id, correlationId: event.correlationId, category: resolveReviewValue(configuration.category, event.category, event), priority, origin: "integracao", requesterName: resolveReviewValue(configuration.requesterName, "Despacho ALRT", event), requesterContact: resolveReviewValue(configuration.requesterContact, "", event) || null, description: resolveReviewValue(configuration.description, event.description, event), address: resolveReviewValue(configuration.address, event.address, event), latitude: resolveReviewValue(configuration.latitude, String(event.latitude), event), longitude: resolveReviewValue(configuration.longitude, String(event.longitude), event) }).$returningId();
    const review = (await tx.select().from(externalIncidentReviews).where(eq(externalIncidentReviews.id, created.id)).limit(1))[0];
    await tx.insert(integrationLogs).values({ workflowId: match.workflow.id, level: "sucesso", source: "workflow.external.review", message: "Evento externo convertido em prévia para revisão humana.", requestData: { incomingEventId: event.id, correlationId: event.correlationId, workflowVersion: match.version.version }, responseData: { reviewId: review.id, automaticEffects: false, occurrenceCreated: false } });
    await tx.insert(auditLogs).values({ resourceType: "external_incident_review", resourceId: review.id, action: "created", actorUserId: null, beforeData: null, afterData: { incomingEventId: event.id, workflowId: match.workflow.id, workflowVersionId: match.version.id, correlationId: event.correlationId, status: "pendente", automaticEffects: false } });
    return { review, duplicate: false };
  });
}

export async function reconcileExternalIncidentReviews() {
  const db = await requireDb();
  const pendingEvents = await db.select().from(alrtIncomingEvents).leftJoin(externalIncidentReviews, eq(externalIncidentReviews.incomingEventId, alrtIncomingEvents.id)).where(and(eq(alrtIncomingEvents.status, "recebido"), isNull(externalIncidentReviews.id))).orderBy(desc(alrtIncomingEvents.receivedAt)).limit(100);
  let created = 0;
  for (const { alrt_incoming_events: event } of pendingEvents) {
    const result = await createExternalIncidentReviewFromEvent(event);
    if (result.review && !result.duplicate) created += 1;
  }
  return { scanned: pendingEvents.length, created };
}

export async function listExternalIncidentReviews() {
  const db = await requireDb();
  await reconcileExternalIncidentReviews();
  return db.select({ review: externalIncidentReviews, workflowName: workflows.name }).from(externalIncidentReviews).innerJoin(workflows, eq(externalIncidentReviews.workflowId, workflows.id)).orderBy(desc(externalIncidentReviews.createdAt)).limit(50);
}

export async function confirmExternalIncidentReview(input: { reviewId: number; actorUserId: number; organizationId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "occurrences.create");
    await check(input.organizationId);
    const review = (await tx.select().from(externalIncidentReviews).where(eq(externalIncidentReviews.id, input.reviewId)).limit(1).for("update"))[0];
    if (!review) throw new TRPCError({ code: "NOT_FOUND", message: "Prévia externa não encontrada." });
    if (review.status !== "pendente") throw new TRPCError({ code: "CONFLICT", message: "Esta prévia já foi revisada." });
    const [scope] = await tx.select({ organizationId: workflowTenantScopes.organizationId }).from(workflowTenantScopes)
      .where(eq(workflowTenantScopes.workflowId, review.workflowId)).limit(1).for("share");
    if (!scope || scope.organizationId !== input.organizationId)
      throw new TRPCError({ code: "FORBIDDEN", message: "Prévia externa sem escopo da organização autorizada." });
    await check(input.organizationId);
    const [created] = await tx.insert(incidents).values({ code: createIncidentCode(), category: review.category, priority: review.priority, origin: review.origin, requesterName: review.requesterName, requesterContact: review.requesterContact, description: review.description, address: review.address, latitude: review.latitude, longitude: review.longitude, createdByUserId: input.actorUserId }).$returningId();
    const incident = (await tx.select().from(incidents).where(eq(incidents.id, created.id)).limit(1))[0];
    if (!incident) throw new Error("Falha ao criar a ocorrência revisada.");
    await tx.insert(incidentTenantScopes).values({ incidentId: incident.id, organizationId: input.organizationId });
    const now = new Date();
    await tx.insert(incidentEvents).values({ incidentId: incident.id, actorUserId: input.actorUserId, eventType: "occurrence_created", nextStatus: incident.status, message: "Ocorrência criada após revisão de evento externo.", metadata: { origin: incident.origin, priority: incident.priority, externalReviewId: review.id, correlationId: review.correlationId } });
    await tx.update(externalIncidentReviews).set({ status: "confirmada", reviewedByUserId: input.actorUserId, reviewedAt: now, createdIncidentId: incident.id }).where(eq(externalIncidentReviews.id, review.id));
    await tx.update(alrtIncomingEvents).set({ status: "processado", createdIncidentId: incident.id, processedAt: now }).where(eq(alrtIncomingEvents.id, review.incomingEventId));
    await tx.insert(auditLogs).values([{ resourceType: "incident", resourceId: incident.id, action: "create_from_external_review", actorUserId: input.actorUserId, beforeData: null, afterData: { ...snapshotIncident(incident), externalReviewId: review.id, correlationId: review.correlationId } }, { resourceType: "external_incident_review", resourceId: review.id, action: "confirmed", actorUserId: input.actorUserId, beforeData: { status: "pendente" }, afterData: { status: "confirmada", incidentId: incident.id, automaticEffects: false } }]);
    return { reviewId: review.id, incident };
  });
}

export async function recordAlrtIngressTestAttempt(input: { correlationId: string; httpStatus: number; result: "received" | "duplicate" | "rejected"; errorCode?: string | null; eventId?: string | null; eventType?: string | null; sourceEnvironment?: string | null }) {
  const db = await requireDb();
  const accepted = input.httpStatus < 400;
  await db.insert(integrationLogs).values({
    level: accepted ? "sucesso" : "erro",
    source: "alrt.ingress.teste",
    message: accepted ? input.result === "duplicate" ? "Teste de recepção ALRT identificado como duplicado." : "Teste de recepção ALRT recebido e persistido na fila de homologação." : `Teste de recepção ALRT rejeitado: ${input.errorCode ?? "erro de validação"}.`,
    endpoint: "/api/integrations/alrt/events",
    requestData: { source: "despacho-alrt", correlationId: input.correlationId, eventId: input.eventId ?? null, eventType: input.eventType ?? null, sourceEnvironment: input.sourceEnvironment ?? null },
    responseData: { result: input.result, automaticEffects: false, occurrenceCreated: false },
    httpStatus: input.httpStatus,
    durationMs: null,
    retryAttempt: 0,
    errorCode: input.errorCode ?? null,
  });
}

const ALRT_RATE_RESERVATION_SOURCE = "alrt.ingress.rate";

/**
 * Shared fixed-window limiter backed by MySQL. GET_LOCK serializes reservations
 * across application replicas without adding another infrastructure service.
 */
export async function consumeAlrtDistributedRateLimit(_key: string, limit: number, now = Date.now()) {
  const db = await requireDb();
  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 60;
  const windowStartMs = Math.floor(now / 60_000) * 60_000;
  const windowStart = new Date(windowStartMs);
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStartMs + 60_000 - now) / 1000));
  const lockName = "axe:alrt:ingress:rate";
  // MySQL named locks belong to physical sessions, not the pool. Reserve one
  // connection for acquisition, every autocommitted reservation, and release.
  const client = db.$client as unknown as { promise?: () => Pool };
  const pool = typeof client.promise === "function" ? client.promise() : client as unknown as Pool;
  if (typeof pool.getConnection !== "function") throw new Error("ALRT requires a MySQL connection pool.");
  const connection = await pool.getConnection();
  let acquired = false;
  let reusable = false;
  try {
    const lockedDb = drizzle({ client: connection });
    const lockResult = await lockedDb.execute(sql`SELECT GET_LOCK(${lockName}, 2) AS acquired`);
    const lockRows = lockResult[0] as unknown as Array<{ acquired?: number | string | null }>;
    const result = lockRows?.[0]?.acquired;
    acquired = result === 1 || result === "1";
    // A definite timeout did not acquire the lock; unknown results must not
    // return a potentially locked session to the pool.
    reusable = result === 0 || result === "0";
    if (!acquired) throw new Error("Não foi possível reservar o limitador ALRT.");
    const current = await lockedDb.select({ total: count() }).from(integrationLogs).where(and(eq(integrationLogs.source, ALRT_RATE_RESERVATION_SOURCE), gte(integrationLogs.createdAt, windowStart), lt(integrationLogs.createdAt, new Date(windowStartMs + 60_000))));
    if (Number(current[0]?.total ?? 0) >= safeLimit) return { allowed: false, retryAfterSeconds };
    await lockedDb.insert(integrationLogs).values({
      level: "info",
      source: ALRT_RATE_RESERVATION_SOURCE,
      message: "Reserva de capacidade do receptor ALRT.",
      endpoint: "/api/integrations/alrt/events",
      requestData: { windowStart: windowStart.toISOString() },
      responseData: { reserved: true },
      retryAttempt: 0,
      createdAt: new Date(now),
    });
    // Retain only a small diagnostic horizon for internal reservation rows.
    await lockedDb.delete(integrationLogs).where(and(eq(integrationLogs.source, ALRT_RATE_RESERVATION_SOURCE), lt(integrationLogs.createdAt, new Date(now - 10 * 60_000))));
    return { allowed: true, retryAfterSeconds: 0 };
  } finally {
    try {
      if (acquired) {
        const lockedDb = drizzle({ client: connection });
        const releaseResult = await lockedDb.execute(sql`SELECT RELEASE_LOCK(${lockName}) AS released`);
        const releaseRows = releaseResult[0] as unknown as Array<{ released?: number | string | null }>;
        const released = releaseRows?.[0]?.released;
        reusable = released === 1 || released === "1";
      }
    } catch {
      reusable = false;
    } finally {
      // Closing the session releases named locks even if RELEASE_LOCK failed.
      if (reusable) connection.release();
      else connection.destroy();
    }
  }
}

export async function listAlrtIngressTestLog(limit = 25) {
  const db = await requireDb();
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  return db.select({ id: integrationLogs.id, level: integrationLogs.level, source: integrationLogs.source, message: integrationLogs.message, requestData: integrationLogs.requestData, responseData: integrationLogs.responseData, httpStatus: integrationLogs.httpStatus, errorCode: integrationLogs.errorCode, createdAt: integrationLogs.createdAt }).from(integrationLogs).where(eq(integrationLogs.source, "alrt.ingress.teste")).orderBy(desc(integrationLogs.createdAt)).limit(safeLimit);
}

export async function auditOperationalReportExport(input: { actorUserId: number; format: "csv" | "pdf"; tenantId?: number | null; report: Awaited<ReturnType<typeof getOperationalReport>> }) {
  const db = await requireDb();
  await db.insert(auditLogs).values({ resourceType: "operational_report", resourceId: 0, action: "export", actorUserId: input.actorUserId, beforeData: null, afterData: { format: input.format, tenantId: input.tenantId ?? null, filters: { startDate: input.report.filters.startDate?.toISOString() ?? null, endDate: input.report.filters.endDate?.toISOString() ?? null, teamId: input.report.filters.teamId }, metrics: input.report.metrics, records: input.report.records.length } });
}

export async function getIncidentTimeline(incidentId: number) {
  const db = await requireDb();
  return db.select({ event: incidentEvents, actorName: users.name, teamCode: teams.code }).from(incidentEvents).leftJoin(users, eq(incidentEvents.actorUserId, users.id)).leftJoin(teams, eq(incidentEvents.teamId, teams.id)).where(eq(incidentEvents.incidentId, incidentId)).orderBy(desc(incidentEvents.createdAt));
}

export async function getIncidentAudit(incidentId: number) {
  const db = await requireDb();
  return db.select({ audit: auditLogs, actorName: users.name }).from(auditLogs).leftJoin(users, eq(auditLogs.actorUserId, users.id)).where(and(eq(auditLogs.resourceType, "incident"), eq(auditLogs.resourceId, incidentId))).orderBy(desc(auditLogs.createdAt));
}

export async function listUsersForAdministration() {
  const db = await requireDb();
  return db.select({ user: users, teamCode: teams.code, teamName: teams.name }).from(users).leftJoin(teams, eq(users.teamId, teams.id));
}

export type GlobalUserAdministrationAuthorization = { session: LocalSessionIdentity; expectedActor: IncidentWriteActorSnapshot };

/** Global management can create base administrators or modify any account.
 * Organizational delegation is deliberately limited to its audited lab
 * contract. Lock actor and target in id order before session/grant rows. */
async function lockGlobalUserAdministration(
  tx: MutationTx, actorUserId: number, authorization: GlobalUserAdministrationAuthorization,
  permissions: string[], targetUserId?: number,
) {
  const ids = [...new Set([actorUserId, ...(targetUserId === undefined ? [] : [targetUserId])])].sort((a,b) => a-b);
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids)).orderBy(users.id).for("update");
  const [actor] = await tx.select({
    id: users.id, active: users.active, openId: users.openId, role: users.role,
    operationalRole: users.operationalRole, teamId: users.teamId,
  }).from(users).where(eq(users.id, actorUserId)).limit(1).for("update");
  const { session, expectedActor } = authorization;
  await assertOperationalSessionAtWriteBoundary({
    identity: session, actorUserId, lockUser: async () => actor,
    lockSession: async () => (await tx.select({
      userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
      revokedAt: localAuthSessions.revokedAt,
    }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)))
      .limit(1).for("update"))[0],
  });
  const liveActor = assertIncidentWriteActor(actor, expectedActor);
  const { lockSuperAdministrator, getLockedMutationPermission } = await import("./accessControl");
  const checkAdmin = await lockSuperAdministrator(tx, liveActor);
  const scopes: LockedMutationPermissionScope[] = [];
  for (const permission of permissions) scopes.push(await getLockedMutationPermission(tx, liveActor, permission));
  const check = async () => {
    // Global settings require super-administrator authority without a
    // separate permission code; even then recheck JWT expiry after waits.
    await assertMutationTarget(tx, undefined, undefined, undefined, session);
    for (const scope of scopes) await assertMutationTarget(tx, scope, undefined, undefined, session);
    checkAdmin();
  };
  await check();
  return check;
}

export async function updateOperationalUser(input: { userId: number; operationalRole: OperationalRole; teamId?: number | null; active?: boolean; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const check = await lockGlobalUserAdministration(tx, input.actorUserId, authorization,
      input.active === false ? ["users.edit", "users.disable"] : ["users.edit"], input.userId);
    const before = (await tx.select().from(users).where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    if (!before) throw new Error("Usuário não encontrado.");
    const resolvedTeamId = input.teamId !== undefined ? input.teamId : before.teamId;
    if (requiresTeamForOperationalRole(input.operationalRole) && !resolvedTeamId) throw new Error("Agente de Campo precisa estar vinculado a uma equipe antes de salvar o perfil.");
    const patch: Partial<typeof users.$inferInsert> = { operationalRole: input.operationalRole, role: input.operationalRole === "administrador" ? "admin" : "user" };
    if (input.teamId !== undefined) patch.teamId = input.teamId;
    if (input.active !== undefined) patch.active = input.active;
    if (resolvedTeamId && (input.teamId !== undefined || input.operationalRole === "agente")) {
      const [team] = await tx.select({ id: teams.id, active: teams.active, organizationId: teams.organizationId, organizationalUnitId: teams.organizationalUnitId })
        .from(teams).where(eq(teams.id, resolvedTeamId)).limit(1).for("share");
      if (!team?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Equipe operacional indisponível." });
      await assertMutationTarget(tx, undefined, team, undefined, authorization.session);
    }
    await check();
    await tx.update(users).set(patch).where(eq(users.id, input.userId));
    if (
      patch.role !== before.role || input.operationalRole !== before.operationalRole ||
      (input.teamId !== undefined && input.teamId !== before.teamId) ||
      input.active === false
    ) {
      // Prevent old privileged sessions from continuing after role/team changes.
      await tx.update(localAuthSessions).set({ revokedAt: new Date() }).where(
        and(eq(localAuthSessions.userId, input.userId), isNull(localAuthSessions.revokedAt)),
      );
    }
    if (input.operationalRole === "agente") {
      const agentRole = (await tx.select().from(accessRoles).where(and(eq(accessRoles.code, "agente_campo"), eq(accessRoles.active, true))).limit(1).for("share"))[0];
      if (!agentRole) throw new Error("O perfil dinâmico Agente de Campo não está disponível ou está inativo.");
      const activeAssignments = await tx.select({ assignment: userRoleAssignments, roleCode: accessRoles.code }).from(userRoleAssignments).innerJoin(accessRoles, eq(accessRoles.id, userRoleAssignments.roleId)).where(and(eq(userRoleAssignments.userId, input.userId), eq(userRoleAssignments.active, true)));
      const agentAssignment = activeAssignments.find(entry => entry.roleCode === "agente_campo");
      const replacedAssignments = activeAssignments.filter(entry => entry.assignment.id !== agentAssignment?.assignment.id);
      for (const entry of replacedAssignments) await tx.update(userRoleAssignments).set({ active: false, activeUserId: null }).where(eq(userRoleAssignments.id, entry.assignment.id));
      if (agentAssignment) await tx.update(userRoleAssignments).set({ active: true, activeUserId: input.userId, teamId: resolvedTeamId, organizationId: null, organizationalUnitId: null }).where(eq(userRoleAssignments.id, agentAssignment.assignment.id));
      else await tx.insert(userRoleAssignments).values({ userId: input.userId, roleId: agentRole.id, activeUserId: input.userId, teamId: resolvedTeamId, organizationId: null, organizationalUnitId: null, assignedByUserId: input.actorUserId });
    }
    const after = (await tx.select().from(users).where(eq(users.id, input.userId)).limit(1))[0];
    if (!after) throw new Error("Falha ao atualizar usuário.");
    await tx.insert(auditLogs).values({ resourceType: "user", resourceId: input.userId, action: "operational_profile_updated", actorUserId: input.actorUserId, beforeData: { operationalRole: before.operationalRole, teamId: before.teamId, active: before.active }, afterData: { operationalRole: after.operationalRole, teamId: after.teamId, active: after.active, dynamicProfile: input.operationalRole === "agente" ? "agente_campo" : null } });
  });
}

export function resolveAgentOperationalReconciliation(user: Pick<User, "operationalRole" | "role" | "teamId">, agentProfileTeamId: number | null) {
  const teamId = user.teamId ?? agentProfileTeamId;
  if (user.operationalRole === "agente" && user.role === "user" && user.teamId === teamId) return null;
  return { operationalRole: "agente" as const, role: "user" as const, teamId };
}

export async function reconcileOperationalRoleWithAssignments(user: User): Promise<User> {
  const db = await getDb();
  if (!db) return user;
  const allAssignments = await db.select({
    id: userRoleAssignments.id, teamId: userRoleAssignments.teamId,
    roleCode: accessRoles.code, active: userRoleAssignments.active,
    roleActive: accessRoles.active, expiresAt: userRoleAssignments.expiresAt,
  }).from(userRoleAssignments).innerJoin(accessRoles, eq(accessRoles.id, userRoleAssignments.roleId))
    .where(eq(userRoleAssignments.userId, user.id));
  const now = new Date();
  const activeAssignments = allAssignments.filter(assignment =>
    assignment.active && assignment.roleActive &&
    (!assignment.expiresAt || assignment.expiresAt > now));
  const qaHistory = allAssignments.some(assignment => isReservedHomologationCode(assignment.roleCode));
  // The auth context must fail closed even on endpoints using the legacy
  // operational role instead of dynamic RBAC.
  if (allAssignments.some(assignment => assignment.active &&
      assignment.expiresAt && assignment.expiresAt <= now)) {
    throw new Error("Atribuição operacional expirada; acesso negado.");
  }
  if (qaHistory && activeAssignments.length === 0) {
    throw new Error("Conta de homologação sem perfil válido; acesso negado.");
  }
  if (managedProfileUnavailable({ role: user.role, openId: user.openId,
    ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: allAssignments.length > 0,
    validAssignmentCount: activeAssignments.length })) {
    throw new Error("Conta sem perfil operacional válido; acesso negado.");
  }
  if (!currentHomologationRuntimeEnabled() &&
      activeAssignments.some(assignment => isReservedHomologationCode(assignment.roleCode))) {
    throw new Error("Conta de homologação bloqueada fora do ambiente isolado.");
  }
  const agentAssignments = activeAssignments.filter(assignment => assignment.roleCode === "agente_campo");
  const agentAssignment = agentAssignments.find(assignment => assignment.teamId === user.teamId) ?? agentAssignments[0];
  if (!agentAssignment) return user;
  const reconciliation = resolveAgentOperationalReconciliation(user, agentAssignment.teamId);
  const target = reconciliation ?? { operationalRole: "agente" as const, role: "user" as const, teamId: user.teamId ?? agentAssignment.teamId };
  const duplicateAssignments = activeAssignments.filter(assignment => assignment.id !== agentAssignment.id);
  const requiresProfileTeamSync = agentAssignment.teamId !== target.teamId;
  if (!reconciliation && !duplicateAssignments.length && !requiresProfileTeamSync) return user;
  await db.transaction(async tx => {
    await tx.update(users).set(target).where(eq(users.id, user.id));
    await tx.update(userRoleAssignments).set({ active: true, activeUserId: user.id, ...(requiresProfileTeamSync ? { teamId: target.teamId } : {}) }).where(eq(userRoleAssignments.id, agentAssignment.id));
    for (const duplicate of duplicateAssignments) await tx.update(userRoleAssignments).set({ active: false, activeUserId: null }).where(eq(userRoleAssignments.id, duplicate.id));
    await tx.insert(auditLogs).values({ resourceType: "user", resourceId: user.id, action: "operational_profile_reconciled", actorUserId: user.id, beforeData: { operationalRole: user.operationalRole, teamId: user.teamId, role: user.role }, afterData: { ...target, sourceProfile: "agente_campo", deactivatedDuplicateAssignments: duplicateAssignments.length } });
  });
  return (await db.select().from(users).where(eq(users.id, user.id)).limit(1))[0] ?? user;
}

export async function createTeam(input: { code: string; name: string; agency: string; organizationId?: number | null; organizationalUnitId?: number | null; actorUserId: number; session: LocalSessionIdentity; expectedActor: IncidentWriteActorSnapshot }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    // A create has no existing team to authorize. Lock the current actor,
    // session and grants before resolving its proposed organization/unit.
    const [actor] = await tx.select({
      id: users.id, active: users.active, openId: users.openId, role: users.role,
      operationalRole: users.operationalRole, teamId: users.teamId,
    }).from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update");
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session, actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor = assertIncidentWriteActor(actor, input.expectedActor);
    const { getLockedMutationPermission, assertLockedTeamCreationTarget } = await import("./accessControl");
    const scope = await getLockedMutationPermission(tx, liveActor, "teams.manage");
    const organizationId = input.organizationId ?? undefined;
    const unitId = input.organizationalUnitId ?? null;
    await assertMutationTarget(tx, undefined, undefined, organizationId, input.session);
    if (unitId !== null) {
      const [unit] = await tx.select({ active: organizationalUnits.active, organizationId: organizationalUnits.organizationId })
        .from(organizationalUnits).where(eq(organizationalUnits.id, unitId)).limit(1).for("share");
      if (organizationId === undefined || !unit?.active || unit.organizationId !== organizationId)
        throw new TRPCError({ code: "FORBIDDEN", message: "Vínculo da unidade organizacional indisponível ou incompatível." });
    }
    if (!Number.isFinite(input.session.expiresAt.getTime()) || input.session.expiresAt.getTime() <= Date.now())
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão expirada. Entre novamente." });
    assertLockedTeamCreationTarget(scope, organizationId ?? null, unitId);
    const [created] = await tx.insert(teams).values({ code: input.code, name: input.name, agency: input.agency, organizationId: input.organizationId ?? null, organizationalUnitId: input.organizationalUnitId ?? null }).$returningId();
    await tx.insert(auditLogs).values({
      resourceType: "team",
      resourceId: created.id,
      action: "create",
      actorUserId: input.actorUserId,
      beforeData: null,
      afterData: { code: input.code, name: input.name, agency: input.agency, organizationId: input.organizationId ?? null, organizationalUnitId: input.organizationalUnitId ?? null },
    });
    return created;
  });
}

export async function listVehicles() {
  const db = await requireDb();
  return db.select({ vehicle: vehicles, teamCode: teams.code, teamName: teams.name }).from(vehicles).leftJoin(teams, eq(vehicles.teamId, teams.id)).orderBy(vehicles.prefix);
}

export async function createVehicle(input: { prefix: string; licensePlate: string; model?: string; type: string; teamId?: number; actorUserId: number; organizationId?: number; session: LocalSessionIdentity; expectedActor: IncidentWriteActorSnapshot }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    if (input.organizationId !== undefined &&
        (!Number.isSafeInteger(input.organizationId) || input.organizationId <= 0))
      throw new TRPCError({ code: "FORBIDDEN", message: "Tenant operacional inválido." });
    // Lock the authenticated actor, session and live grants before reading
    // the target. A router snapshot cannot authorize a post-revocation write.
    const [actor] = await tx.select({
      id: users.id, active: users.active, openId: users.openId, role: users.role,
      operationalRole: users.operationalRole, teamId: users.teamId,
    }).from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update");
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session, actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor = assertIncidentWriteActor(actor, input.expectedActor);
    const { getLockedMutationPermission } = await import("./accessControl");
    const scope = await getLockedMutationPermission(tx, liveActor, "vehicles.manage");
    // Preserve the existing shared team lock against concurrent transfers;
    // include the unit and current active state for actual authorization.
    let team: MutationTeam | undefined;
    if (input.teamId !== undefined) {
      const [candidate] = await tx.select({
        id: teams.id, active: teams.active, organizationId: teams.organizationId,
        organizationalUnitId: teams.organizationalUnitId,
      }).from(teams).where(eq(teams.id, input.teamId)).limit(1).for("share");
      if (!candidate) throw new TRPCError({ code: "NOT_FOUND", message: "Equipe não encontrada." });
      if (!candidate.active)
        throw new TRPCError({ code: "FORBIDDEN", message: "Equipe operacional inativa." });
      team = candidate;
    }
    // For a legacy call with a tenant-bound team, persist its tenant link too.
    // Never derive it from an unlocked team or a caller-controlled snapshot.
    const organizationId = input.organizationId ?? team?.organizationId ?? undefined;
    await assertMutationTarget(tx, scope, team, organizationId, input.session);
    const [created] = await tx.insert(vehicles).values({
      prefix: input.prefix,
      licensePlate: input.licensePlate,
      model: input.model ?? null,
      type: input.type,
      teamId: input.teamId ?? null,
    }).$returningId();
    if (organizationId !== undefined)
      await tx.insert(vehicleTenantScopes).values({ vehicleId: created.id, organizationId });
    await tx.insert(auditLogs).values({
      resourceType: "vehicle",
      resourceId: created.id,
      action: "create",
      actorUserId: input.actorUserId,
      beforeData: null,
      afterData: { prefix: input.prefix, licensePlate: input.licensePlate, model: input.model ?? null, type: input.type, teamId: input.teamId ?? null },
    });
    return created;
  });
}

export async function updateVehicleStatus(input: { vehicleId: number; status: typeof vehicles.$inferInsert.status; actorUserId: number; session: LocalSessionIdentity; expectedActor?: IncidentWriteActorSnapshot; expectedTenantId?: number }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    if (input.expectedTenantId !== undefined &&
        (!Number.isSafeInteger(input.expectedTenantId) || input.expectedTenantId <= 0))
      throw new TRPCError({ code: "BAD_REQUEST", message: "Empresa operacional inválida." });
    // Revalidate session, current actor and permission at the write boundary.
    const [actor] = await tx.select({
      id: users.id, active: users.active, openId: users.openId, role: users.role,
      operationalRole: users.operationalRole, teamId: users.teamId,
    }).from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update");
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session, actorUserId: input.actorUserId,
      lockUser: async () => actor,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
        revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions)
        .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
    const liveActor = assertIncidentWriteActor(actor, input.expectedActor);
    const { getLockedMutationPermission } = await import("./accessControl");
    const scope = await getLockedMutationPermission(tx, liveActor, "vehicles.manage");
    // Match the team-before-vehicle lock order of dispatch. This initial read
    // is only a lock-order hint and may not be used as a current authorization.
    const [hint] = await tx.select({ teamId: vehicles.teamId })
      .from(vehicles).where(eq(vehicles.id, input.vehicleId)).limit(1);
    if (!hint) throw new TRPCError({ code: "NOT_FOUND", message: "Viatura não encontrada." });
    const team = hint.teamId === null ? undefined :
      await assertIncidentWriteTeam(tx, hint.teamId, input.expectedTenantId, false);
    const [before] = await tx.select().from(vehicles)
      .where(eq(vehicles.id, input.vehicleId)).limit(1).for("update");
    if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Viatura não encontrada." });
    if (before.teamId !== hint.teamId)
      throw new TRPCError({ code: "CONFLICT", message: "Vínculo da viatura alterado. Atualize os dados." });
    const [vehicleScope] = await tx.select({ organizationId: vehicleTenantScopes.organizationId })
      .from(vehicleTenantScopes).where(eq(vehicleTenantScopes.vehicleId, input.vehicleId)).limit(1).for("update");
    if (input.expectedTenantId !== undefined && vehicleScope?.organizationId !== input.expectedTenantId)
      throw new TRPCError({ code: "FORBIDDEN", message: "Viatura fora da empresa autorizada." });
    // Reject scope/team mismatches, expired permissions and inactive tenants
    // even if the router's earlier tenant check passed.
    await assertMutationTarget(tx, scope, team, input.expectedTenantId ?? vehicleScope?.organizationId, input.session);
    await tx.update(vehicles).set({ status: input.status }).where(eq(vehicles.id, input.vehicleId));
    await tx.insert(auditLogs).values({
      resourceType: "vehicle",
      resourceId: input.vehicleId,
      action: "status_updated",
      actorUserId: input.actorUserId,
      beforeData: { status: before.status },
      afterData: { status: input.status },
    });
  });
}

export async function listAccessRoles() {
  const db = await requireDb();
  const [roles, assignmentCounts, permissionRows] = await Promise.all([
    db.select().from(accessRoles).orderBy(accessRoles.name),
    db.select({ roleId: userRoleAssignments.roleId, total: count(userRoleAssignments.id) }).from(userRoleAssignments).where(eq(userRoleAssignments.active, true)).groupBy(userRoleAssignments.roleId),
    db.select({ roleId: rolePermissions.roleId, permissionId: rolePermissions.permissionId }).from(rolePermissions),
  ]);
  const countByRole = new Map(assignmentCounts.map(row => [row.roleId, Number(row.total)]));
  const permissionsByRole = new Map<number, number[]>();
  for (const row of permissionRows) permissionsByRole.set(row.roleId, [...(permissionsByRole.get(row.roleId) ?? []), row.permissionId]);
  return roles.map(role => ({ role, assignedUsers: countByRole.get(role.id) ?? 0, permissionIds: permissionsByRole.get(role.id) ?? [] }));
}

export async function listAccessPermissions() {
  const db = await requireDb();
  return db.select().from(accessPermissions).where(eq(accessPermissions.active, true)).orderBy(accessPermissions.resource, accessPermissions.action);
}

export async function createAccessPermission(input: RoleCatalogCreationAuthorization & { code: string; resource: string; action: string; description?: string }) {
  const db = await requireDb();
  const code = input.code.trim().toLowerCase();
  const resource = input.resource.trim().toLowerCase();
  const action = input.action.trim().toLowerCase();
  if (isReservedHomologationCode(code) || isReservedHomologationCode(resource)) {
    throw new Error("Código reservado: permissões com prefixo homolog_ não podem ser criadas manualmente.");
  }
  if (code !== `${resource}.${action}`) throw new Error("O código da permissão deve corresponder a recurso.ação.");
  return db.transaction(async tx => {
    const check = await lockRoleCatalogCreation(tx, input);
    const duplicate = (await tx.select({ id: accessPermissions.id }).from(accessPermissions).where(eq(accessPermissions.code, code)).limit(1))[0];
    if (duplicate) throw new Error("Já existe uma permissão local com este código.");
    await check();
    const [created] = await tx.insert(accessPermissions).values({ code, resource, action, description: input.description?.trim() || null }).$returningId();
    await tx.insert(auditLogs).values({ resourceType: "access_permission", resourceId: created.id, action: "create", actorUserId: input.actorUserId, beforeData: null, afterData: { code, resource, action, description: input.description?.trim() || null } });
    return created;
  });
}

export async function listOrganizationsAndUnits() {
  const db = await requireDb();
  const [organizationRows, unitRows] = await Promise.all([
    db.select().from(organizations).where(eq(organizations.active, true)).orderBy(organizations.name),
    db.select().from(organizationalUnits).where(eq(organizationalUnits.active, true)).orderBy(organizationalUnits.name),
  ]);
  return { organizations: organizationRows, units: unitRows };
}

export async function hasAnyOrganization() {
  const db = await requireDb();
  const row = (await db.select({ id: organizations.id }).from(organizations).limit(1))[0];
  return Boolean(row);
}

type OperationalMapSettings = {
  centerLatitude: number;
  centerLongitude: number;
  defaultZoom: number;
  mapType: "roadmap" | "satellite" | "terrain" | "hybrid";
  trafficEnabled: boolean;
  autoFitEnabled: boolean;
  fallbackMode: "automatic" | "openstreetmap" | "google_only";
};

const defaultMapSettings: OperationalMapSettings = {
  centerLatitude: -27.0976,
  centerLongitude: -48.9104,
  defaultZoom: 13,
  mapType: "roadmap",
  trafficEnabled: false,
  autoFitEnabled: true,
  fallbackMode: "automatic",
};

function formatMapSettings(row?: typeof generalSettings.$inferSelect): OperationalMapSettings {
  if (!row) return defaultMapSettings;
  return {
    centerLatitude: Number(row.mapCenterLatitude),
    centerLongitude: Number(row.mapCenterLongitude),
    defaultZoom: row.mapDefaultZoom,
    mapType: row.mapType as OperationalMapSettings["mapType"],
    trafficEnabled: row.mapTrafficEnabled,
    autoFitEnabled: row.mapAutoFitEnabled,
    fallbackMode: row.mapFallbackMode as OperationalMapSettings["fallbackMode"],
  };
}

export async function getOperationalMapSettings() {
  const db = await requireDb();
  const row = (await db.select().from(generalSettings).where(eq(generalSettings.id, 1)).limit(1))[0];
  return formatMapSettings(row);
}

export async function listFutureGeneralSettingEntries() {
  const db = await requireDb();
  return db.select().from(generalSettingEntries).where(eq(generalSettingEntries.active, true)).orderBy(generalSettingEntries.section, generalSettingEntries.settingKey);
}

export async function updateGeneralMapSettings(input: OperationalMapSettings & { actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const settings: OperationalMapSettings = {
    centerLatitude: input.centerLatitude,
    centerLongitude: input.centerLongitude,
    defaultZoom: input.defaultZoom,
    mapType: input.mapType,
    trafficEnabled: input.trafficEnabled,
    autoFitEnabled: input.autoFitEnabled,
    fallbackMode: input.fallbackMode,
  };
  return db.transaction(async tx => {
    const check = await lockGlobalUserAdministration(tx, input.actorUserId, authorization, []);
    const before = (await tx.select().from(generalSettings).where(eq(generalSettings.id, 1)).limit(1).for("update"))[0];
    await check();
    const values = { mapCenterLatitude: String(settings.centerLatitude), mapCenterLongitude: String(settings.centerLongitude), mapDefaultZoom: settings.defaultZoom, mapType: settings.mapType, mapTrafficEnabled: settings.trafficEnabled, mapAutoFitEnabled: settings.autoFitEnabled, mapFallbackMode: settings.fallbackMode };
    if (before) await tx.update(generalSettings).set(values).where(eq(generalSettings.id, 1));
    else await tx.insert(generalSettings).values({ id: 1, ...values });
    await tx.insert(auditLogs).values({ resourceType: "general_settings", resourceId: 1, action: "map_configuration_updated", actorUserId: input.actorUserId, beforeData: before ? formatMapSettings(before) : null, afterData: settings });
    return settings;
  });
}

export function createManualUserOpenId() {
  return `manual:${nanoid(21)}`;
}

export function shouldLinkPreprovisionedUser(input: { hasExistingOpenId: boolean; hasCorporateEmail: boolean; hasPreprovisionedEmail: boolean }) {
  return !input.hasExistingOpenId && input.hasCorporateEmail && input.hasPreprovisionedEmail;
}

export function requiresTeamForOperationalRole(role: OperationalRole) {
  return role === "agente";
}

/** system.configure may be granted at organization scope. Require a
 * current organization-wide grant for hierarchy writes, and a global grant
 * for creating a new organization, rather than widening a unit/team grant. */
async function lockConfigurationActor(tx: MutationTx, actorUserId: number, authorization: GlobalUserAdministrationAuthorization) {
  const [actor] = await tx.select({
    id: users.id, active: users.active, openId: users.openId, role: users.role,
    operationalRole: users.operationalRole, teamId: users.teamId,
  }).from(users).where(eq(users.id, actorUserId)).limit(1).for("update");
  const { session, expectedActor } = authorization;
  await assertOperationalSessionAtWriteBoundary({
    identity: session, actorUserId, lockUser: async () => actor,
    lockSession: async () => (await tx.select({
      userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
      revokedAt: localAuthSessions.revokedAt,
    }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti)))
      .limit(1).for("update"))[0],
  });
  const liveActor = assertIncidentWriteActor(actor, expectedActor);
  return liveActor;
}

export async function lockConfigurationPermission(tx: MutationTx, actorUserId: number, authorization: GlobalUserAdministrationAuthorization, permission = "system.configure") {
  const liveActor = await lockConfigurationActor(tx, actorUserId, authorization);
  const { session } = authorization;
  const { getLockedMutationPermission } = await import("./accessControl");
  const scope = await getLockedMutationPermission(tx, liveActor, permission);
  return (organizationId?: number) => assertMutationTarget(tx, scope, undefined, organizationId, session);
}

export async function createOrganization(input: { code: string; name: string; actorUserId: number; initializeOnly?: boolean }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = input.initializeOnly
      ? await lockGlobalUserAdministration(tx, input.actorUserId, authorization, [])
      : await lockConfigurationPermission(tx, input.actorUserId, authorization);
    await check();
    if (input.initializeOnly) {
      // The bootstrap emptiness check belongs to the insertion transaction.
      // Explicit repeatable-read plus locking range read prevents concurrent
      // first-organization inserts; a deadlock loser aborts, never retries here.
      const [existing] = await tx.select({ id: organizations.id }).from(organizations)
        .orderBy(organizations.id).limit(1).for("update");
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "A configuração inicial já foi concluída." });
    }
    await check();
    const [created] = await tx.insert(organizations).values({ code: input.code, name: input.name }).$returningId();
    await tx.insert(auditLogs).values({ resourceType: "organization", resourceId: created.id, action: "create", actorUserId: input.actorUserId, beforeData: null, afterData: { code: input.code, name: input.name } });
    return created;
  }, { isolationLevel: "repeatable read" });
}

/** Serialize all hierarchy changes for one organization before reading
 * descendant/parent rows. Different organizations retain independent locks. */
async function lockOrganizationHierarchy(tx: MutationTx, organizationId: number) {
  const [organization] = await tx.select({ active: organizations.active }).from(organizations)
    .where(eq(organizations.id, organizationId)).limit(1).for("update");
  if (!organization?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Organização operacional inativa ou indisponível." });
  return tx.select().from(organizationalUnits).where(eq(organizationalUnits.organizationId, organizationId))
    .orderBy(organizationalUnits.id).for("update");
}

export async function createOrganizationalUnit(input: { organizationId: number; parentId?: number | null; type: typeof organizationalUnits.$inferInsert.type; code: string; name: string; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization);
    const units = await lockOrganizationHierarchy(tx, input.organizationId);
    await check(input.organizationId);
    const parentIssue = getOrganizationalUnitParentIssue({ unitId: 0, organizationId: input.organizationId, parentId: input.parentId, units });
    if (parentIssue) throw new TRPCError({ code: "BAD_REQUEST", message: parentIssue });
    const [created] = await tx.insert(organizationalUnits).values({ organizationId: input.organizationId, parentId: input.parentId ?? null, type: input.type, code: input.code, name: input.name }).$returningId();
    await tx.insert(auditLogs).values({ resourceType: "organizational_unit", resourceId: created.id, action: "create", actorUserId: input.actorUserId, beforeData: null, afterData: { organizationId: input.organizationId, parentId: input.parentId ?? null, type: input.type, code: input.code, name: input.name } });
    return created;
  });
}

type OrganizationalUnitHierarchy = Pick<typeof organizationalUnits.$inferSelect, "id" | "organizationId" | "parentId"> & { active?: boolean };

export function getOrganizationalUnitParentIssue(input: { unitId: number; organizationId: number; parentId?: number | null; units: OrganizationalUnitHierarchy[] }) {
  if (input.parentId === null || input.parentId === undefined) return null;
  if (input.parentId === input.unitId) return "Uma unidade não pode ser pai de si mesma.";
  const unitsById = new Map(input.units.map(unit => [unit.id, unit]));
  const visited = new Set<number>();
  let currentId: number | null = input.parentId;
  while (currentId !== null) {
    const current = unitsById.get(currentId);
    if (!current || current.organizationId !== input.organizationId) return "A unidade-pai deve existir e pertencer à mesma organização.";
    if (current.active === false) return "A unidade-pai e seus ancestrais devem estar ativos.";
    if (current.id === input.unitId) return "A unidade-pai não pode ser uma unidade filha desta hierarquia.";
    if (visited.has(current.id)) return "A hierarquia atual contém um ciclo e precisa ser corrigida antes da edição.";
    visited.add(current.id);
    currentId = current.parentId;
  }
  return null;
}

export async function updateOrganization(input: { organizationId: number; code: string; name: string; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization);
    const before = (await tx.select().from(organizations).where(eq(organizations.id, input.organizationId)).limit(1).for("update"))[0];
    if (!before) throw new Error("Organização não encontrada.");
    await check(input.organizationId);
    const duplicate = (await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.code, input.code)).limit(1))[0];
    if (duplicate && duplicate.id !== input.organizationId) throw new Error("Já existe uma organização com este código.");
    await check(input.organizationId);
    await tx.update(organizations).set({ code: input.code, name: input.name }).where(eq(organizations.id, input.organizationId));
    await tx.insert(auditLogs).values({ resourceType: "organization", resourceId: input.organizationId, action: "update", actorUserId: input.actorUserId, beforeData: { code: before.code, name: before.name }, afterData: { code: input.code, name: input.name } });
    return { id: input.organizationId };
  });
}

export async function updateOrganizationalUnit(input: { unitId: number; parentId?: number | null; type: typeof organizationalUnits.$inferInsert.type; code: string; name: string; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization);
    // A nonlocking lookup only identifies the organization lock; all actual
    // hierarchy decisions use the current rows read after that lock.
    const [hint] = await tx.select({ organizationId: organizationalUnits.organizationId }).from(organizationalUnits)
      .where(eq(organizationalUnits.id, input.unitId)).limit(1);
    if (!hint) throw new Error("Unidade organizacional não encontrada.");
    const units = await lockOrganizationHierarchy(tx, hint.organizationId);
    const before = units.find(unit => unit.id === input.unitId);
    if (!before) throw new TRPCError({ code: "CONFLICT", message: "Vínculo da unidade organizacional alterado." });
    await check(before.organizationId);
    const parentIssue = getOrganizationalUnitParentIssue({ unitId: before.id, organizationId: before.organizationId, parentId: input.parentId, units });
    if (parentIssue) throw new TRPCError({ code: "BAD_REQUEST", message: parentIssue });
    // The schema enforces uniqueness per organization, not globally.
    if (units.some(unit => unit.id !== input.unitId && unit.code === input.code))
      throw new Error("Já existe uma unidade organizacional com este código nesta organização.");
    await tx.update(organizationalUnits).set({ parentId: input.parentId ?? null, type: input.type, code: input.code, name: input.name }).where(eq(organizationalUnits.id, input.unitId));
    await tx.insert(auditLogs).values({ resourceType: "organizational_unit", resourceId: input.unitId, action: "update", actorUserId: input.actorUserId, beforeData: { parentId: before.parentId, type: before.type, code: before.code, name: before.name }, afterData: { parentId: input.parentId ?? null, type: input.type, code: input.code, name: input.name } });
    return { id: input.unitId };
  });
}

export async function listUsersWithAccess(input: { page: number; pageSize: number; search?: string; active?: boolean }) {
  const db = await requireDb();
  const filters = [];
  if (input.search?.trim()) filters.push(or(like(users.name, `%${input.search.trim()}%`), like(users.email, `%${input.search.trim()}%`), like(users.openId, `%${input.search.trim()}%`)));
  if (input.active !== undefined) filters.push(eq(users.active, input.active));
  const where = filters.length ? and(...filters) : undefined;
  const [rows, totalRows] = await Promise.all([
    db.select({ user: users, profile: userProfiles, teamCode: teams.code, teamName: teams.name }).from(users).leftJoin(userProfiles, eq(userProfiles.userId, users.id)).leftJoin(teams, eq(users.teamId, teams.id)).where(where).orderBy(desc(users.lastSignedIn)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(users).where(where),
  ]);
  const ids = rows.map(row => row.user.id);
  const assignments = ids.length ? await db.select({ assignment: userRoleAssignments, role: accessRoles }).from(userRoleAssignments).innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id)).where(and(inArray(userRoleAssignments.userId, ids), eq(userRoleAssignments.active, true))) : [];
  const assignmentsByUser = new Map<number, typeof assignments>();
  for (const assignment of assignments) assignmentsByUser.set(assignment.assignment.userId, [...(assignmentsByUser.get(assignment.assignment.userId) ?? []), assignment]);
  return { rows: await Promise.all(rows.map(async row => ({ ...row, profile: row.profile ? { ...row.profile, avatarUrl: row.profile.avatarStorageKey ? (await storageGet(row.profile.avatarStorageKey)).url : null } : null, assignments: assignmentsByUser.get(row.user.id) ?? [] }))), total: Number(totalRows[0]?.total ?? 0) };
}

export async function createManualUser(input: { displayName: string; email: string; username?: string | null; passwordHash?: string | null; employeeId?: string | null; institutionalId?: string | null; phone?: string | null; jobTitle?: string | null; operationalRole: OperationalRole; active: boolean; teamId?: number | null; roleId: number; organizationId?: number | null; organizationalUnitId?: number | null; roleTeamId?: number | null; actorUserId: number }, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const email = input.email.trim().toLowerCase();
  if (requiresTeamForOperationalRole(input.operationalRole) && !input.teamId) throw new Error("Agentes de campo devem ser vinculados a uma equipe no pré-cadastro.");
  return db.transaction(async tx => {
    // Only trusted internal fixtures/bootstrap call this writer without
    // authorization. Every HTTP caller supplies an authenticated snapshot.
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization,
      ["users.edit", "roles.assign"]);
    const duplicateEmail = (await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1))[0];
    if (duplicateEmail) throw new Error("Já existe um usuário cadastrado com este e-mail.");
    if (input.username) {
      const duplicateUsername = (await tx.select({ id: users.id }).from(users).where(eq(users.username, input.username)).limit(1))[0];
      if (duplicateUsername) throw new Error("Este nome de usuário já está em uso.");
    }
    if (input.employeeId) {
      const duplicateEmployee = (await tx.select({ id: userProfiles.id }).from(userProfiles).where(eq(userProfiles.employeeId, input.employeeId)).limit(1))[0];
      if (duplicateEmployee) throw new Error("A matrícula informada já está vinculada a outro usuário.");
    }
    const role = (await tx.select().from(accessRoles).where(eq(accessRoles.id, input.roleId)).limit(1).for("share"))[0];
    if (!role || !role.active) throw new Error("Perfil não encontrado ou inativo.");
    // The pre-registration form cannot set an expiry; use a separate
    // audited assignment to prevent indefinite QA access.
    if (isReservedHomologationCode(role.code)) {
      throw new Error("Pré-cadastro de homologação: crie o usuário com perfil comum e atribua depois o perfil temporário com validade.");
    }
    const initialScope = {
      defaultScope: role.defaultScope, organizationId: input.organizationId,
      organizationalUnitId: input.organizationalUnitId, teamId: input.roleTeamId,
    };
    if (!isRoleScopeAssignmentValid(initialScope)) throw new Error("O escopo informado não atende ao nível exigido pelo perfil.");
    // Provisioning and subsequent role assignment use the same structural
    // validation, before the user, profile, assignment or audit is inserted.
    await assertAssignmentRelationships(tx, initialScope);
    if (check) await check();
    const openId = createManualUserOpenId();
    const [created] = await tx.insert(users).values({ openId, username: input.username ?? null, passwordHash: input.passwordHash ?? null, name: input.displayName, email, loginMethod: input.passwordHash ? "local_password" : "preprovisioned", role: input.operationalRole === "administrador" ? "admin" : "user", operationalRole: input.operationalRole, teamId: input.teamId ?? null, active: input.active }).$returningId();
    await tx.insert(userProfiles).values({ userId: created.id, displayName: input.displayName, employeeId: input.employeeId ?? null, institutionalId: input.institutionalId ?? null, phone: input.phone ?? null, jobTitle: input.jobTitle ?? null, authType: "preprovisioned" });
    const [assignment] = await tx.insert(userRoleAssignments).values({ userId: created.id, roleId: input.roleId, organizationId: input.organizationId ?? null, organizationalUnitId: input.organizationalUnitId ?? null, teamId: input.roleTeamId ?? null, activeUserId: created.id, assignedByUserId: input.actorUserId }).$returningId();
    await tx.insert(auditLogs).values([
      { resourceType: "user", resourceId: created.id, action: input.passwordHash ? "local_user_provisioned" : "manual_preprovision", actorUserId: input.actorUserId, beforeData: null, afterData: { displayName: input.displayName, email, username: input.username ?? null, employeeId: input.employeeId ?? null, institutionalId: input.institutionalId ?? null, operationalRole: input.operationalRole, active: input.active } },
      { resourceType: "user_role_assignment", resourceId: assignment.id, action: "create", actorUserId: input.actorUserId, beforeData: null, afterData: { userId: created.id, roleId: input.roleId, organizationId: input.organizationId ?? null, organizationalUnitId: input.organizationalUnitId ?? null, teamId: input.roleTeamId ?? null } },
    ]);
    return { id: created.id };
  });
}

export async function setUserLocalCredentials(input: { userId: number; username: string; passwordHash: string; actorUserId: number }, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization, ["users.edit"], input.userId);
    const user = (await tx.select({ id: users.id, username: users.username }).from(users).where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    if (!user) throw new Error("Usuário não encontrado.");
    const duplicate = (await tx.select({ id: users.id }).from(users).where(eq(users.username, input.username)).limit(1))[0];
    if (duplicate && duplicate.id !== user.id) throw new Error("Este nome de usuário já está em uso.");
    if (check) await check();
    await tx.update(users).set({ username: input.username, passwordHash: input.passwordHash, loginMethod: "local_password", failedLoginAttempts: 0, lockedUntil: null }).where(eq(users.id, user.id));
    // A credential reset must invalidate active JWTs in the SAME transaction.
    await tx.update(localAuthSessions).set({ revokedAt: new Date() }).where(
      and(eq(localAuthSessions.userId, user.id), isNull(localAuthSessions.revokedAt)),
    );
    await tx.insert(auditLogs).values({ resourceType: "user", resourceId: user.id, action: "local_credentials_set", actorUserId: input.actorUserId, beforeData: { username: user.username }, afterData: { username: input.username } });
    return { id: user.id, username: input.username };
  });
}

/**
 * Install protected QA profiles ONLY on an explicitly opted-in isolated stack.
 * Creates neither credentials nor user assignments. The DB transaction is
 * atomic and idempotent for an unchanged protected catalogue.
 */
export async function installHomologationProfiles(input: { actorUserId: number }, authorization?: GlobalUserAdministrationAuthorization) {
  if (!currentHomologationRuntimeEnabled()) throw new Error("Perfis de homologação disponíveis apenas no ambiente isolado autorizado.");
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization, ["roles.create"]);
    const requiredCodes = [...new Set(HOMOLOGATION_PROFILES.flatMap(profile => [...profile.permissionCodes]))];
    const permissions = await tx.select({ id: accessPermissions.id, code: accessPermissions.code })
      .from(accessPermissions).where(and(inArray(accessPermissions.code, requiredCodes), eq(accessPermissions.active, true)));
    const idsByCode = new Map(permissions.map(p => [p.code, p.id]));
    const missing = requiredCodes.filter(code => !idsByCode.has(code));
    // Never generate placeholder privileges or partially provision a profile.
    if (missing.length) throw new Error("Catálogo de permissões incompleto para homologação: " + missing.join(", "));
    const created: string[] = [];
    const existing: string[] = [];
    for (const profile of HOMOLOGATION_PROFILES) {
      const role = (await tx.select({ id: accessRoles.id, isSystem: accessRoles.isSystem,
        active: accessRoles.active, defaultScope: accessRoles.defaultScope })
        .from(accessRoles).where(eq(accessRoles.code, profile.code)).limit(1))[0];
      const intended = profile.permissionCodes.map(code => idsByCode.get(code)!).sort((a,b)=>a-b);
      if (role) {
        const assigned = await tx.select({ id: rolePermissions.permissionId })
          .from(rolePermissions).where(eq(rolePermissions.roleId, role.id));
        const actual = assigned.map(row => row.id).sort((a,b)=>a-b);
        if (!role.isSystem || !role.active || role.defaultScope !== profile.defaultScope ||
            JSON.stringify(actual) !== JSON.stringify(intended)) {
          throw new Error("Perfil reservado de homologação divergente: " + profile.code);
        }
        existing.push(profile.code);
        continue;
      }
      if (check) await check();
      const [saved] = await tx.insert(accessRoles).values({
        code: profile.code, name: profile.name, description: profile.description,
        defaultScope: profile.defaultScope, isSystem: true, active: true,
      }).$returningId();
      await tx.insert(rolePermissions).values(intended.map(permissionId => ({
        roleId: saved.id, permissionId,
      })));
      await tx.insert(auditLogs).values({
        resourceType: "access_role", resourceId: saved.id, action: "homologation_profile_installed",
        actorUserId: input.actorUserId, beforeData: null,
        afterData: { code: profile.code, defaultScope: profile.defaultScope,
          permissionCodes: [...profile.permissionCodes], assignedUsers: 0 },
      });
      created.push(profile.code);
    }
    return { created, existing, assignedUsers: 0, stage: "homologation" as const };
  });
}

type RoleCatalogCreationAuthorization = {
  actorUserId: number;
  session: LocalSessionIdentity;
  expectedActor: IncidentWriteActorSnapshot;
};

async function lockRoleCatalogCreation(tx: MutationTx, input: RoleCatalogCreationAuthorization) {
  const [actor] = await tx.select({
    id: users.id, active: users.active, openId: users.openId, role: users.role,
    operationalRole: users.operationalRole, teamId: users.teamId,
  }).from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update");
  await assertOperationalSessionAtWriteBoundary({
    identity: input.session, actorUserId: input.actorUserId,
    lockUser: async () => actor,
    lockSession: async () => (await tx.select({
      userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
      revokedAt: localAuthSessions.revokedAt,
    }).from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
      .limit(1).for("update"))[0],
  });
  const liveActor = assertIncidentWriteActor(actor, input.expectedActor);
  const { lockSuperAdministrator, getLockedMutationPermission } = await import("./accessControl");
  const checkAdmin = await lockSuperAdministrator(tx, liveActor);
  const scope = await getLockedMutationPermission(tx, liveActor, "roles.create");
  // Catalog entries are global. Recheck session, grant and super-admin
  // expiry together, including after any subsequent target lock wait.
  const check = async () => {
    await assertMutationTarget(tx, scope, undefined, undefined, input.session);
    checkAdmin();
  };
  await check();
  return check;
}

export async function createAccessRole(input: RoleCatalogCreationAuthorization & { code: string; name: string; description?: string; defaultScope: typeof accessRoles.$inferInsert.defaultScope; permissionIds: number[] }) {
  const normalizedCode = input.code.trim().toLowerCase();
  if (isReservedHomologationCode(normalizedCode)) {
    throw new Error("Código reservado: utilize o catálogo protegido de homologação.");
  }
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockRoleCatalogCreation(tx, input);
    const duplicate = (await tx.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.code, normalizedCode)).limit(1))[0];
    if (duplicate) throw new Error("Já existe um perfil local com este código.");
    await check();
    const [created] = await tx.insert(accessRoles).values({ code: normalizedCode, name: input.name, description: input.description ?? null, defaultScope: input.defaultScope, isSystem: false }).$returningId();
    if (input.permissionIds.length) await tx.insert(rolePermissions).values(input.permissionIds.map(permissionId => ({ roleId: created.id, permissionId })));
    await tx.insert(auditLogs).values({ resourceType: "access_role", resourceId: created.id, action: "create", actorUserId: input.actorUserId, beforeData: null, afterData: { code: normalizedCode, name: input.name, defaultScope: input.defaultScope, permissionIds: input.permissionIds } });
    return created;
  });
}

export async function updateAccessRole(input: { roleId: number; name?: string; description?: string | null; defaultScope?: typeof accessRoles.$inferInsert.defaultScope; permissionIds?: number[]; active?: boolean; actorUserId: number; session?: LocalSessionIdentity; expectedActor?: IncidentWriteActorSnapshot }) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const changesAccess=input.permissionIds!==undefined||input.defaultScope!==undefined||input.active!==undefined;
    // Discover candidate assignees, then lock users in deterministic order
    // before the role row, consistent with session and assignment writers.
    const hints=changesAccess?await tx.select({userId:userRoleAssignments.userId})
      .from(userRoleAssignments).where(and(eq(userRoleAssignments.roleId,input.roleId),eq(userRoleAssignments.active,true))):[];
    const lockedIds=[...new Set([...hints.map(r=>r.userId),...(input.session?[input.actorUserId]:[])])].sort((a,b)=>a-b);
    for(let i=0;i<lockedIds.length;i+=200){
      await tx.select({id:users.id}).from(users).where(inArray(users.id,lockedIds.slice(i,i+200))).orderBy(users.id).for("update");
    }
    const before=(await tx.select().from(accessRoles).where(eq(accessRoles.id,input.roleId)).limit(1).for("update"))[0];
    if(!before)throw new Error("Perfil não encontrado.");
    if(!canUpdateRoleDefinition({isSystem:before.isSystem,permissionIdsProvided:input.permissionIds!==undefined,defaultScopeProvided:input.defaultScope!==undefined,active:input.active}))throw new Error("Perfis padrão não permitem alteração de matriz ou ativação.");
    let affectedUserIds:number[]=[];
    if(changesAccess){
      // The initial nonlocking snapshot may omit a just-added binding.
      // Assignment/reactivation hold a shared role lock until commit.
      // Never silently miss the new user's session revocation; reject and
      // require retry if the lock set is incomplete.
      const current=await tx.select({userId:userRoleAssignments.userId})
        .from(userRoleAssignments).where(and(eq(userRoleAssignments.roleId,input.roleId),eq(userRoleAssignments.active,true))).for("share");
      affectedUserIds=[...new Set(current.map(row=>row.userId))].sort((a,b)=>a-b);
      if(affectedUserIds.some(id=>!lockedIds.includes(id)))
        throw new TRPCError({code:"CONFLICT",message:"Vínculos do perfil alterados simultaneamente. Tente novamente."});
    }
    if(input.session){
      const identity=input.session;
      const actor=(await tx.select({id:users.id,active:users.active,openId:users.openId,role:users.role,
        operationalRole:users.operationalRole,teamId:users.teamId}).from(users)
        .where(eq(users.id,input.actorUserId)).limit(1).for("update"))[0];
      await assertOperationalSessionAtWriteBoundary({identity,actorUserId:input.actorUserId,lockUser:async()=>actor,
        lockSession:async()=>(await tx.select({userId:localAuthSessions.userId,expiresAt:localAuthSessions.expiresAt,revokedAt:localAuthSessions.revokedAt})
          .from(localAuthSessions).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity.jti))).limit(1).for("update"))[0]});
      const liveActor=assertIncidentWriteActor(actor,input.expectedActor);
      const {lockSuperAdministrator,getLockedMutationPermission}=await import("./accessControl");
      const checkAdmin=await lockSuperAdministrator(tx,liveActor);
      const scope=await getLockedMutationPermission(tx,liveActor,"roles.edit");
      await assertMutationTarget(tx,scope,undefined,undefined,identity);
      checkAdmin();
    }
    for(let i=0;i<affectedUserIds.length;i+=200){
      await tx.update(localAuthSessions).set({revokedAt:new Date()}).where(
        and(inArray(localAuthSessions.userId,affectedUserIds.slice(i,i+200)),isNull(localAuthSessions.revokedAt)));
    }
    const patch: Partial<typeof accessRoles.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.defaultScope !== undefined) patch.defaultScope = input.defaultScope;
    if (input.active !== undefined) patch.active = input.active;
    if (Object.keys(patch).length) await tx.update(accessRoles).set(patch).where(eq(accessRoles.id, input.roleId));
    if (input.permissionIds) {
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, input.roleId));
      if (input.permissionIds.length) await tx.insert(rolePermissions).values(input.permissionIds.map(permissionId => ({ roleId: input.roleId, permissionId })));
    }
    const after = (await tx.select().from(accessRoles).where(eq(accessRoles.id, input.roleId)).limit(1).for("share"))[0];
    await tx.insert(auditLogs).values({ resourceType: "access_role", resourceId: input.roleId, action: "update", actorUserId: input.actorUserId, beforeData: { name: before.name, description: before.description, defaultScope: before.defaultScope, active: before.active }, afterData: { name: after?.name, description: after?.description, defaultScope: after?.defaultScope, active: after?.active, permissionIds: input.permissionIds } });
  });
}

async function assertAssignmentRelationships(
  tx: Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0],
  input: RoleScopeAssignment,
) {
  const unit = input.organizationalUnitId == null ? null :
    (await tx.select({ organizationId: organizationalUnits.organizationId })
      .from(organizationalUnits).where(eq(organizationalUnits.id, input.organizationalUnitId))
      .limit(1).for("update"))[0] ?? null;
  const team = input.teamId == null ? null :
    (await tx.select({ organizationId: teams.organizationId, organizationalUnitId: teams.organizationalUnitId })
      .from(teams).where(eq(teams.id, input.teamId)).limit(1).for("update"))[0] ?? null;
  assertRoleScopeRelationships(input, { unit, team });
}

type AssignUserRoleInput = { userId: number; roleId: number; organizationId?: number | null; organizationalUnitId?: number | null; teamId?: number | null; expiresAt?: Date | null; actorUserId: number };

export async function assignUserRole(input: AssignUserRoleInput, authorization?: GlobalUserAdministrationAuthorization) {
  return assignUserRoleInternal(input, undefined, authorization);
}

/** Candidate internal entry point; not enabled in the operational routers. */
export async function assignUserRoleWithDelegation(input: AssignUserRoleInput, session: LocalSessionIdentity) {
  if (!session || session.userId !== input.actorUserId)
    throw new AdministrativeDelegationDenied();
  return assignUserRoleInternal(input, session);
}

async function assignUserRoleInternal(input: AssignUserRoleInput, session?: LocalSessionIdentity, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization, ["roles.assign"], input.userId);
    if (session) {
      const decision = await reviewDelegationForAssignmentWrite(tx, {
        identity: session, targetUserId: input.userId, operation: "assign",
        roleId: input.roleId, scope: { organizationId: input.organizationId,
          organizationalUnitId: input.organizationalUnitId, teamId: input.teamId },
        expiresAt: input.expiresAt,
      });
      if (decision !== "allow_global_review" && decision !== "allow_organization_review")
        throw new AdministrativeDelegationDenied();
    }
    // Session registration uses this same user-row lock. A role change must
    // serialize against new logins, and it must reject unknown users.
    const lockedUser = (await tx.select({ id: users.id, role: users.role, openId: users.openId, operationalRole: users.operationalRole }).from(users)
      .where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    if (!lockedUser) throw new Error("Usuário não encontrado.");
    const role = (await tx.select().from(accessRoles).where(eq(accessRoles.id, input.roleId)).limit(1).for("share"))[0];
    if (!role || !role.active) throw new Error("Perfil não encontrado ou inativo.");
    const previous = await tx.select({
      id: userRoleAssignments.id,
      roleId: userRoleAssignments.roleId,
      roleCode: accessRoles.code,
    }).from(userRoleAssignments)
      .innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
      .where(and(eq(userRoleAssignments.userId, input.userId), eq(userRoleAssignments.active, true)))
      .for("update");
    if (isReservedHomologationCode(role.code)) {
      const blockedAdmin = isBlockedAdminForHomologation({
        role: lockedUser.role,
        openId: lockedUser.openId,
        ownerOpenId: ENV.ownerOpenId,
        operationalRole: lockedUser.operationalRole,
        activeRoleCodes: previous.map(item => item.roleCode),
      });
      if (blockedAdmin ||
          (role.code === "homolog_agente_campo" && lockedUser.operationalRole !== "agente")) {
        throw new Error("A função operacional ou privilégio administrativo do usuário é incompatível com o perfil de homologação.");
      }
      if (!validateHomologationRoleAssignment({
        code: role.code, stage: process.env.AXE_DEPLOYMENT_STAGE,
        enabled: process.env.AXE_HOMOLOGATION_ENABLED,
        userIsBaseAdmin: blockedAdmin,
        organizationId: input.organizationId, teamId: input.teamId, expiresAt: input.expiresAt,
      })) throw new Error("Perfil de homologação exige ambiente isolado, empresa, usuário comum e validade máxima de 14 dias.");
      if (input.teamId) {
        const team = (await tx.select({ organizationId: teams.organizationId })
          .from(teams).where(eq(teams.id, input.teamId)).limit(1))[0];
        if (!team || team.organizationId !== input.organizationId) {
          throw new Error("A equipe de homologação pertence a outra organização.");
        }
      }
    }
    if (!isRoleScopeAssignmentValid({ defaultScope: role.defaultScope, organizationId: input.organizationId, organizationalUnitId: input.organizationalUnitId, teamId: input.teamId })) throw new Error("O escopo informado não atende ao nível exigido pelo perfil.");
    await assertAssignmentRelationships(tx, { ...input, defaultScope: role.defaultScope });
    if (check) await check();
    if (session && session.expiresAt.getTime() <= Date.now()) throw new AdministrativeDelegationDenied();
    if (previous.length) await tx.update(userRoleAssignments).set({ active: false, activeUserId: null }).where(and(eq(userRoleAssignments.userId, input.userId), eq(userRoleAssignments.active, true)));
    const [created] = await tx.insert(userRoleAssignments).values({ userId: input.userId, roleId: input.roleId, organizationId: input.organizationId ?? null, organizationalUnitId: input.organizationalUnitId ?? null, teamId: input.teamId ?? null, activeUserId: input.userId, expiresAt: input.expiresAt ?? null, assignedByUserId: input.actorUserId }).$returningId();
    // The replacement and session revocation are one atomic transaction:
    // no previously issued token can retain an obsolete role assignment.
    await tx.update(localAuthSessions).set({ revokedAt: new Date() }).where(
      and(eq(localAuthSessions.userId, input.userId), isNull(localAuthSessions.revokedAt)),
    );
    const auditPayload = buildRbacGrantAuditPayload({
      actorUserId: input.actorUserId,
      targetUserId: input.userId,
      roleId: input.roleId,
      roleCode: role.code,
      organizationId: input.organizationId,
      organizationalUnitId: input.organizationalUnitId,
      teamId: input.teamId,
      expiresAt: input.expiresAt,
      replacedAssignmentIds: previous.map(assignment => assignment.id),
      replacedRoleIds: previous.map(assignment => assignment.roleId),
      sessionsRevokedAt: new Date(),
    });
    await tx.insert(auditLogs).values({ resourceType: "user_role_assignment", resourceId: created.id, action: "profile_replaced", actorUserId: input.actorUserId, beforeData: auditPayload.beforeData, afterData: auditPayload.afterData });
    return created;
  });
}

type SetRoleAssignmentActiveInput = { assignmentId: number; active: boolean; actorUserId: number };

export async function setUserRoleAssignmentActive(input: SetRoleAssignmentActiveInput, authorization?: GlobalUserAdministrationAuthorization) {
  return setUserRoleAssignmentActiveInternal(input, undefined, authorization);
}

/** Internal candidate: require an authenticated identity and explicit target.
 * The historical assignment must belong to that target in the same transaction.
 * Not connected to operational routes. */
export async function setUserRoleAssignmentActiveWithDelegation(
  input: SetRoleAssignmentActiveInput & { targetUserId: number },
  session: LocalSessionIdentity,
) {
  if (!session || session.userId !== input.actorUserId)
    throw new AdministrativeDelegationDenied();
  return setUserRoleAssignmentActiveInternal(input, { session, targetUserId: input.targetUserId });
}

/** Lookup supplies a target hint for the unchanged HTTP input. The locked
 * transaction checks ownership again; this is NOT an authorization decision. */
export async function setUserRoleAssignmentActiveFromAuthenticatedSession(
  input: SetRoleAssignmentActiveInput, session: LocalSessionIdentity,
) {
  if (!session || session.userId !== input.actorUserId)
    throw new AdministrativeDelegationDenied();
  const db = await requireDb();
  const [hint] = await db.select({ userId: userRoleAssignments.userId })
    .from(userRoleAssignments).where(eq(userRoleAssignments.id, input.assignmentId)).limit(1);
  if (!hint) throw new AdministrativeDelegationDenied();
  return setUserRoleAssignmentActiveWithDelegation({ ...input, targetUserId: hint.userId }, session);
}

async function setUserRoleAssignmentActiveInternal(
  input: SetRoleAssignmentActiveInput,
  delegation?: { session: LocalSessionIdentity; targetUserId: number },
  authorization?: GlobalUserAdministrationAuthorization,
) {
  const db = await requireDb();
  await db.transaction(async tx => {
    if (delegation) {
      const decision = await reviewDelegationForAssignmentWrite(tx, {
        identity: delegation.session, targetUserId: delegation.targetUserId,
        operation: input.active ? "reactivate" : "deactivate", assignmentId: input.assignmentId,
      });
      if (decision !== "allow_global_review" && decision !== "allow_organization_review")
        throw new AdministrativeDelegationDenied();
    }
    const hint = (await tx.select().from(userRoleAssignments).where(eq(userRoleAssignments.id, input.assignmentId)).limit(1))[0];
    if (delegation && hint?.userId !== delegation.targetUserId)
      throw new AdministrativeDelegationDenied();
    if (!hint) throw new Error("Vínculo de perfil não encontrado.");
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization, ["roles.assign"], hint.userId);
    // Prevent issuance from crossing a role reassignment without observing
    // its revocation; use the same users-row lock as JWT registration.
    const lockedUser = (await tx.select({ id: users.id, role: users.role, openId: users.openId, operationalRole: users.operationalRole }).from(users)
      .where(eq(users.id, hint.userId)).limit(1).for("update"))[0];
    if (!lockedUser) throw new Error("Usuário do vínculo não encontrado.");
    const before=(await tx.select().from(userRoleAssignments).where(eq(userRoleAssignments.id,input.assignmentId)).limit(1).for("update"))[0];
    if(!before||before.userId!==hint.userId)throw new TRPCError({code:"CONFLICT",message:"Vínculo de perfil alterado."});
    const role = (await tx.select({
      code: accessRoles.code, active: accessRoles.active, defaultScope: accessRoles.defaultScope,
    }).from(accessRoles).where(eq(accessRoles.id, before.roleId)).limit(1).for("share"))[0];
    if (input.active && !role) throw new Error("Perfil do vínculo não encontrado.");
    const replaced = input.active
      ? await tx.select({ id: userRoleAssignments.id, roleCode: accessRoles.code })
          .from(userRoleAssignments)
          .innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
          .where(and(eq(userRoleAssignments.userId, before.userId), eq(userRoleAssignments.active, true), ne(userRoleAssignments.id, input.assignmentId)))
          .for("update")
      : [];
    if (input.active && role) {
      const team = before.teamId && isReservedHomologationCode(role.code)
        ? (await tx.select({organizationId:teams.organizationId}).from(teams)
          .where(eq(teams.id,before.teamId)).limit(1))[0] : null;
      const blockedAdmin = isBlockedAdminForHomologation({
        role: lockedUser.role,
        openId: lockedUser.openId,
        ownerOpenId: ENV.ownerOpenId,
        operationalRole: lockedUser.operationalRole,
        activeRoleCodes: replaced.map(item => item.roleCode),
      });
      // Validate inside the same transaction and user row lock, BEFORE
      // replacing roles or revoking existing sessions.
      assertRoleReactivationAllowed({
        activate:true,roleCode:role.code,roleActive:role.active,
        defaultScope:role.defaultScope,organizationId:before.organizationId,
        organizationalUnitId:before.organizationalUnitId,teamId:before.teamId,
        teamOrganizationId:team?.organizationId ?? null,expiresAt:before.expiresAt,
        userIsBaseAdmin:blockedAdmin,
        stage:process.env.AXE_DEPLOYMENT_STAGE,qaEnabled:process.env.AXE_HOMOLOGATION_ENABLED,
      });
      await assertAssignmentRelationships(tx, { ...before, defaultScope: role.defaultScope });
    }
    if (check) await check();
    if (delegation && delegation.session.expiresAt.getTime() <= Date.now()) throw new AdministrativeDelegationDenied();
    if (replaced.length) await tx.update(userRoleAssignments).set({ active: false, activeUserId: null }).where(and(eq(userRoleAssignments.userId, before.userId), eq(userRoleAssignments.active, true), ne(userRoleAssignments.id, input.assignmentId)));
    await tx.update(userRoleAssignments).set({ active: input.active, activeUserId: input.active ? before.userId : null }).where(eq(userRoleAssignments.id, input.assignmentId));
    // Role assignments are an authorization boundary: revoke old sessions.
    await tx.update(localAuthSessions).set({ revokedAt: new Date() }).where(
      and(eq(localAuthSessions.userId, before.userId), isNull(localAuthSessions.revokedAt)),
    );
    const auditPayload = buildRbacRevocationAuditPayload({
      actorUserId: input.actorUserId,
      targetUserId: before.userId,
      assignmentId: input.assignmentId,
      roleId: before.roleId,
      roleCode: role?.code ?? "unknown",
      organizationId: before.organizationId,
      organizationalUnitId: before.organizationalUnitId,
      teamId: before.teamId,
      expiresAt: before.expiresAt,
      previousActive: before.active,
      nextActive: input.active,
      replacedAssignmentIds: replaced.map(assignment => assignment.id),
      sessionsRevokedAt: new Date(),
    });
    await tx.insert(auditLogs).values({ resourceType: "user_role_assignment", resourceId: input.assignmentId, action: input.active ? "activate_profile_exclusive" : "deactivate", actorUserId: input.actorUserId, beforeData: auditPayload.beforeData, afterData: auditPayload.afterData });
  });
}

export async function updateUserProfileAccess(input: { userId: number; active?: boolean; displayName?: string | null; employeeId?: string | null; institutionalId?: string | null; phone?: string | null; jobTitle?: string | null; mfaEnabled?: boolean; accessExpiresAt?: Date | null; actorUserId: number }, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  await db.transaction(async tx => {
    const check = authorization && await lockGlobalUserAdministration(tx, input.actorUserId, authorization,
      [input.active === false ? "users.disable" : "users.edit"], input.userId);
    // Serialize access-policy changes against session issuance for this user.
    const beforeUser = (await tx.select().from(users).where(eq(users.id, input.userId)).limit(1).for("update"))[0];
    if (!beforeUser) throw new Error("Usuário não encontrado.");
    const beforeProfile = (await tx.select().from(userProfiles).where(eq(userProfiles.userId, input.userId)).limit(1))[0];
    if (check) await check();
    if (input.active !== undefined) await tx.update(users).set({ active: input.active }).where(eq(users.id, input.userId));
    if (input.active === false ||
        (input.mfaEnabled !== undefined && input.mfaEnabled !== beforeProfile?.mfaEnabled) ||
        input.accessExpiresAt !== undefined) {
      await tx.update(localAuthSessions).set({ revokedAt: new Date() }).where(
        and(eq(localAuthSessions.userId, input.userId), isNull(localAuthSessions.revokedAt)),
      );
    }
    const profilePatch = {
      userId: input.userId,
      displayName: input.displayName !== undefined ? input.displayName : beforeProfile?.displayName ?? null,
      employeeId: input.employeeId !== undefined ? input.employeeId : beforeProfile?.employeeId ?? null,
      institutionalId: input.institutionalId !== undefined ? input.institutionalId : beforeProfile?.institutionalId ?? null,
      phone: input.phone !== undefined ? input.phone : beforeProfile?.phone ?? null,
      jobTitle: input.jobTitle !== undefined ? input.jobTitle : beforeProfile?.jobTitle ?? null,
      mfaEnabled: input.mfaEnabled !== undefined ? input.mfaEnabled : beforeProfile?.mfaEnabled ?? false,
      accessExpiresAt: input.accessExpiresAt !== undefined ? input.accessExpiresAt : beforeProfile?.accessExpiresAt ?? null,
    };
    await tx.insert(userProfiles).values(profilePatch).onDuplicateKeyUpdate({ set: profilePatch });
    await tx.insert(auditLogs).values({ resourceType: "user", resourceId: input.userId, action: "access_profile_updated", actorUserId: input.actorUserId, beforeData: { active: beforeUser.active }, afterData: { active: input.active ?? beforeUser.active, displayName: profilePatch.displayName, employeeId: profilePatch.employeeId, institutionalId: profilePatch.institutionalId, phone: profilePatch.phone, jobTitle: profilePatch.jobTitle, mfaEnabled: profilePatch.mfaEnabled, accessExpiresAt: profilePatch.accessExpiresAt?.toISOString() ?? null } });
  });
}

export type WorkflowDefinition = {
  nodes: Array<{ id: string; type: string; label: string; position: { x: number; y: number }; configuration: Record<string, unknown> }>;
  edges: Array<{ id: string; source: string; target: string }>;
  metadata: {
    mode: "simulacao";
    definitionVersion: 1;
    automation: {
      requestedMode: "simulacao" | "producao_protegida";
      activationRule: "manual" | "incident.created" | "incident.status_changed" | "integration.alrt_alert";
      targetConnection: string;
      activationStatus: "bloqueada";
      requiresApproval: true;
    };
  };
};

const defaultWorkflowAutomation = (): WorkflowDefinition["metadata"]["automation"] => ({ requestedMode: "simulacao", activationRule: "manual", targetConnection: "nenhuma", activationStatus: "bloqueada", requiresApproval: true });

export function createInitialSimulatedWorkflowDefinition(): WorkflowDefinition {
  return { nodes: [], edges: [], metadata: { mode: "simulacao", definitionVersion: 1, automation: defaultWorkflowAutomation() } };
}

export type WorkflowValidationReport = { valid: boolean; errors: string[]; warnings: string[] };

export function normalizeWorkflowDefinition(value: unknown): WorkflowDefinition {
  if (!value || typeof value !== "object") return createInitialSimulatedWorkflowDefinition();
  const candidate = value as { nodes?: unknown; edges?: unknown; metadata?: unknown };
  const nodes = Array.isArray(candidate.nodes) ? candidate.nodes.flatMap(node => {
    if (!node || typeof node !== "object") return [];
    const current = node as { id?: unknown; type?: unknown; label?: unknown; position?: unknown; configuration?: unknown };
    if (typeof current.id !== "string" || typeof current.type !== "string" || typeof current.label !== "string" || !current.position || typeof current.position !== "object") return [];
    const position = current.position as { x?: unknown; y?: unknown };
    if (typeof position.x !== "number" || typeof position.y !== "number") return [];
    return [{ id: current.id, type: current.type, label: current.label, position: { x: position.x, y: position.y }, configuration: current.configuration && typeof current.configuration === "object" && !Array.isArray(current.configuration) ? current.configuration as Record<string, unknown> : {} }];
  }) : [];
  const edges = Array.isArray(candidate.edges) ? candidate.edges.flatMap(edge => {
    if (!edge || typeof edge !== "object") return [];
    const current = edge as { id?: unknown; source?: unknown; target?: unknown };
    return typeof current.id === "string" && typeof current.source === "string" && typeof current.target === "string" ? [{ id: current.id, source: current.source, target: current.target }] : [];
  }) : [];
  const rawAutomation = candidate.metadata && typeof candidate.metadata === "object" && "automation" in candidate.metadata ? (candidate.metadata as { automation?: unknown }).automation : null;
  const automationCandidate = rawAutomation && typeof rawAutomation === "object" ? rawAutomation as Partial<WorkflowDefinition["metadata"]["automation"]> : {};
  const requestedMode = automationCandidate.requestedMode === "producao_protegida" ? "producao_protegida" : "simulacao";
  const activationRule = ["manual", "incident.created", "incident.status_changed", "integration.alrt_alert"].includes(String(automationCandidate.activationRule)) ? automationCandidate.activationRule as WorkflowDefinition["metadata"]["automation"]["activationRule"] : "manual";
  const targetConnection = typeof automationCandidate.targetConnection === "string" && automationCandidate.targetConnection.trim() ? automationCandidate.targetConnection.trim().slice(0, 100) : "nenhuma";
  return { nodes, edges, metadata: { mode: "simulacao", definitionVersion: 1, automation: { requestedMode, activationRule, targetConnection, activationStatus: "bloqueada", requiresApproval: true } } };
}

function configurationText(configuration: Record<string, unknown>, key: string) {
  const value = configuration[key];
  return typeof value === "string" ? value.trim() : "";
}

export function getWorkflowNodeConfigurationErrors(node: WorkflowDefinition["nodes"][number]) {
  const configuration = node.configuration;
  if (configuration.sla !== undefined) {
    const explicitlyHuman = configuration.requiresHumanTask === true;
    if (node.type.startsWith("trigger.") || !explicitlyHuman) {
      return ["SLA só pode ser configurado em tarefa humana com requiresHumanTask=true."];
    }
    if (!workflowSlaConfigurationSchema.safeParse(configuration.sla).success) {
      return ["A tarefa humana precisa conter uma configuração SLA válida."];
    }
  }
  if (node.type === "trigger.manual") return configurationText(configuration, "inputLabel") ? [] : ["O gatilho manual precisa de um nome para a entrada de teste."];
  if (node.type === "trigger.external_data") {
    const sourceApplication = configurationText(configuration, "sourceApplication");
    const environment = configurationText(configuration, "environment");
    const errors = [];
    if (!sourceApplication) errors.push("A entrada externa precisa informar a aplicação de origem.");
    if (sourceApplication && !["despacho_alrt", "aplicacao_parceira"].includes(sourceApplication)) errors.push("A aplicação de origem da entrada externa é inválida.");
    if (!configurationText(configuration, "sourceConnection")) errors.push("A entrada externa precisa informar a conexão de referência.");
    if (!configurationText(configuration, "eventType")) errors.push("A entrada externa precisa informar o tipo de evento.");
    if (environment !== "homologacao") errors.push("A entrada externa só pode ser configurada para homologação nesta etapa.");
    return errors;
  }
  if (node.type === "form.d008") {
    const parsedRequirement = workflowFormRequirementSchema.safeParse(configuration);
    return parsedRequirement.success
      ? []
      : ["A etapa de formulário D-008 precisa conter referência e política válidas."];
  }
  if (node.type === "decision.condition") {
    const errors: string[] = [];
    const condition = configuration.condition;
    const trueTargetNodeId = configurationText(configuration, "trueTargetNodeId");
    const falseTargetNodeId = configurationText(configuration, "falseTargetNodeId");
    const parsedCondition = workflowConditionSchema.safeParse(condition);
    if (!parsedCondition.success) errors.push("A decisão precisa conter uma condição no-code válida.");
    if (!trueTargetNodeId) errors.push("A decisão precisa informar o destino verdadeiro (trueTargetNodeId).");
    if (!falseTargetNodeId) errors.push("A decisão precisa informar o destino falso (falseTargetNodeId).");
    if (trueTargetNodeId && falseTargetNodeId && trueTargetNodeId === falseTargetNodeId) {
      errors.push("Os destinos verdadeiro e falso da decisão precisam ser distintos.");
    }
    return errors;
  }
  if (node.type === "condition.if") {
    const operator = configurationText(configuration, "operator");
    const errors = [];
    if (!configurationText(configuration, "field")) errors.push("A condição precisa informar o campo a avaliar.");
    if (!operator) errors.push("A condição precisa informar um operador.");
    if (!configurationText(configuration, "value")) errors.push("A condição precisa informar um valor de comparação.");
    if (operator && !["equals", "contains", "greater_than", "less_than"].includes(operator)) errors.push("O operador da condição é inválido.");
    return errors;
  }
  if (node.type === "data.transform") {
    const errors = [];
    if (!configurationText(configuration, "sourceField")) errors.push("A transformação precisa informar o campo de origem.");
    if (!configurationText(configuration, "targetField")) errors.push("A transformação precisa informar o campo de destino.");
    return errors;
  }
  if (node.type === "occurrence.create") {
    const priority = configurationText(configuration, "priority");
    const status = configurationText(configuration, "status");
    const origin = configurationText(configuration, "origin");
    const creationMode = configurationText(configuration, "creationMode");
    const errors = [];
    if (!configurationText(configuration, "category")) errors.push("A criação de ocorrência precisa de uma categoria.");
    if (!priority) errors.push("A criação de ocorrência precisa de uma prioridade.");
    if (priority && !["baixa", "media", "alta", "critica", "{{alert.priority}}"].includes(priority)) errors.push("A prioridade da ocorrência é inválida.");
    if (creationMode && !["simulacao", "revisao_obrigatoria"].includes(creationMode)) errors.push("O modo de criação da ocorrência é inválido.");
    if (creationMode === "revisao_obrigatoria") {
      for (const [field, label] of [["description", "descrição"], ["address", "endereço"], ["latitude", "latitude"], ["longitude", "longitude"]] as const) {
        if (!configurationText(configuration, field)) errors.push(`A revisão humana precisa mapear ${label}.`);
      }
    }
    if (status && !["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada", "concluida", "cancelada"].includes(status)) errors.push("A situação inicial da ocorrência é inválida.");
    if (origin && !["central", "telefone", "chat", "video", "sensor", "agente", "integracao"].includes(origin)) errors.push("A origem da ocorrência é inválida.");
    for (const coordinate of ["latitude", "longitude"]) {
      const value = configurationText(configuration, coordinate);
      if (value && !["{{alert.latitude}}", "{{alert.longitude}}"].includes(value) && !Number.isFinite(Number(value))) errors.push(`O campo ${coordinate} precisa conter uma coordenada numérica.`);
    }
    for (const resource of ["assignedTeamId", "assignedVehicleId"]) {
      const value = configurationText(configuration, resource);
      if (value && (!Number.isInteger(Number(value)) || Number(value) <= 0)) errors.push(`O campo ${resource} precisa conter um identificador positivo.`);
    }
    return errors;
  }
  if (node.type === "dispatch.simulate") {
    const strategy = configurationText(configuration, "strategy");
    return ["manual", "primeira_disponivel"].includes(strategy) ? [] : ["O despacho simulado precisa de uma estratégia válida."];
  }
  if (node.type === "notification.simulate") {
    const channel = configurationText(configuration, "channel");
    const errors = [];
    if (!channel) errors.push("A notificação simulada precisa de um canal.");
    if (channel && !["painel_interno", "email_simulado", "webhook_simulado"].includes(channel)) errors.push("O canal de notificação é inválido.");
    if (!configurationText(configuration, "messageTemplate")) errors.push("A notificação simulada precisa de uma mensagem.");
    return errors;
  }
  if (["trail.start", "trail.end"].includes(node.type)) return [];
  return ["O tipo de nó informado não é suportado."];
}

export function validateWorkflowDefinition(value: unknown, options: { forPublication?: boolean } = {}): WorkflowValidationReport {
  const definition = normalizeWorkflowDefinition(value);
  const errors: string[] = [];
  const warnings: string[] = [];
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const node of definition.nodes) {
    if (!node.id.trim()) errors.push("Todo nó precisa de um identificador.");
    if (nodeIds.has(node.id)) errors.push(`O identificador de nó ${node.id} está duplicado.`);
    nodeIds.add(node.id);
    const configurationErrors = getWorkflowNodeConfigurationErrors(node);
    if (options.forPublication) errors.push(...configurationErrors.map(error => `${node.label}: ${error}`));
    else warnings.push(...configurationErrors.map(error => `${node.label}: ${error}`));
  }
  for (const edge of definition.edges) {
    if (edgeIds.has(edge.id)) errors.push(`A conexão ${edge.id} está duplicada.`);
    edgeIds.add(edge.id);
    if (edge.source === edge.target) errors.push(`A conexão ${edge.id} não pode retornar ao mesmo nó.`);
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) errors.push(`A conexão ${edge.id} aponta para um nó inexistente.`);
  }
  if (!definition.nodes.length) warnings.push("Inclua ao menos um nó antes de publicar o workflow.");
  const triggerNodes = definition.nodes.filter(node => node.type.startsWith("trigger."));
  const trailStarts = definition.nodes.filter(node => node.type === "trail.start");
  const trailEnds = definition.nodes.filter(node => node.type === "trail.end");
  if (definition.nodes.length && !triggerNodes.length) warnings.push("Inclua um gatilho para indicar como o workflow deve começar.");
  const nodesWithInput = new Set(definition.edges.map(edge => edge.target));
  const nodesWithOutput = new Set(definition.edges.map(edge => edge.source));
  const disconnected = definition.nodes.filter(node => !node.type.startsWith("trigger.") && !nodesWithInput.has(node.id));
  if (disconnected.length) warnings.push("Há nós sem conexão de entrada.");
  if (options.forPublication) {
    if (!definition.nodes.length) errors.push("Um workflow publicado precisa conter nós.");
    if (!triggerNodes.length) errors.push("Um workflow publicado precisa iniciar por um gatilho.");
    if (trailStarts.length || trailEnds.length) {
      if (trailStarts.length !== 1) errors.push("A trilha precisa conter exatamente um marcador de início.");
      if (trailEnds.length !== 1) errors.push("A trilha precisa conter exatamente um marcador de fim.");
      for (const start of trailStarts) if (!nodesWithInput.has(start.id)) errors.push(`O marcador de início "${start.label}" precisa receber a conexão do gatilho.`);
      for (const end of trailEnds) {
        if (!nodesWithInput.has(end.id)) errors.push(`O marcador de fim "${end.label}" precisa receber uma conexão de entrada.`);
        if (nodesWithOutput.has(end.id)) errors.push(`O marcador de fim "${end.label}" não pode possuir conexões de saída.`);
      }
    }
    if (definition.nodes.length > 1 && !definition.edges.length) errors.push("Conecte os nós antes de publicar o workflow.");
    for (const node of definition.nodes.filter(node => node.type === "decision.condition")) {
      const trueTargetNodeId = configurationText(node.configuration, "trueTargetNodeId");
      const falseTargetNodeId = configurationText(node.configuration, "falseTargetNodeId");
      const outgoing = definition.edges.filter(edge => edge.source === node.id);
      if (outgoing.length !== 2) {
        errors.push(`A decisão "${node.label}" precisa possuir exatamente duas conexões de saída.`);
        continue;
      }
      const outgoingTargets = new Set(outgoing.map(edge => edge.target));
      if (
        !trueTargetNodeId
        || !falseTargetNodeId
        || trueTargetNodeId === falseTargetNodeId
        || !outgoingTargets.has(trueTargetNodeId)
        || !outgoingTargets.has(falseTargetNodeId)
        || outgoingTargets.size !== 2
      ) {
        errors.push(`As saídas da decisão "${node.label}" precisam corresponder aos destinos verdadeiro e falso declarados.`);
      }
    }
    if (definition.nodes.length > 1) {
      for (const trigger of triggerNodes) {
        if (nodesWithInput.has(trigger.id)) errors.push(`O gatilho "${trigger.label}" não pode receber conexões de entrada.`);
        if (!nodesWithOutput.has(trigger.id)) errors.push(`O gatilho "${trigger.label}" precisa iniciar ao menos uma conexão.`);
      }
      for (const node of disconnected) errors.push(`O nó "${node.label}" precisa receber uma conexão de entrada.`);
      const edgesBySource = new Map<string, string[]>();
      for (const edge of definition.edges) edgesBySource.set(edge.source, [...(edgesBySource.get(edge.source) ?? []), edge.target]);
      const reachable = new Set<string>();
      const queue = triggerNodes.map(node => node.id);
      while (queue.length) {
        const current = queue.shift();
        if (!current || reachable.has(current)) continue;
        reachable.add(current);
        for (const target of edgesBySource.get(current) ?? []) queue.push(target);
      }
      for (const node of definition.nodes.filter(node => !reachable.has(node.id))) errors.push(`O nó "${node.label}" não é alcançável a partir de um gatilho.`);
    }
    if (definition.metadata.automation.requestedMode === "producao_protegida") warnings.push("A automação real está apenas preparada: a execução permanece bloqueada até homologação, permissão específica e aprovação operacional.");
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function buildWorkflowAuditLog(input: { workflowId: number; actorUserId: number; action: "create" | "update_versioned" | "publish_activate" | "deactivate" | "delete"; beforeData: Record<string, unknown> | null; afterData: Record<string, unknown> | null }) {
  return { resourceType: "workflow", resourceId: input.workflowId, action: input.action, actorUserId: input.actorUserId, beforeData: input.beforeData, afterData: input.afterData };
}

export type SimulatedExecutionPlan = {
  finalStatus: "concluida" | "falha" | "dead_letter";
  outputData: Record<string, unknown> | null;
  errorData: Record<string, unknown> | null;
  steps: Array<{ nodeId: string; nodeType: string; status: "concluida" | "falha" | "dead_letter"; outputData: Record<string, unknown> | null; errorData: Record<string, unknown> | null; durationMs: number }>;
};

export function buildSimulatedExecutionPlan(definition: unknown, inputData: Record<string, unknown> | null, attempt: number, maxAttempts: number): SimulatedExecutionPlan {
  const normalized = normalizeWorkflowDefinition(definition);
  const edgesBySource = new Map<string, string[]>();
  for (const edge of normalized.edges) edgesBySource.set(edge.source, [...(edgesBySource.get(edge.source) ?? []), edge.target]);
  const nodeById = new Map(normalized.nodes.map(node => [node.id, node]));
  const ordered: WorkflowDefinition["nodes"] = [];
  const visited = new Set<string>();
  const queue = normalized.nodes.filter(node => node.type.startsWith("trigger.")).map(node => node.id);
  while (queue.length) {
    const nodeId = queue.shift();
    if (!nodeId || visited.has(nodeId)) continue;
    const node = nodeById.get(nodeId);
    if (!node) continue;
    visited.add(nodeId);
    ordered.push(node);
    for (const target of edgesBySource.get(nodeId) ?? []) queue.push(target);
  }
  const executionNodes = ordered.length === normalized.nodes.length ? ordered : normalized.nodes;
  const forcedFailure = inputData?.simulateFailure === true || executionNodes.some(node => node.configuration.forceFailure === true);
  const failureStatus = attempt >= maxAttempts ? "dead_letter" as const : "falha" as const;
  const failureNodeId = executionNodes.at(-1)?.id;
  const steps = executionNodes.map((node, index) => {
    const shouldFail = forcedFailure && node.id === failureNodeId;
    return {
      nodeId: node.id,
      nodeType: node.type,
      status: shouldFail ? failureStatus : "concluida" as const,
      outputData: shouldFail ? null : { simulation: true, nodeLabel: node.label, processedOrder: index + 1 },
      errorData: shouldFail ? { code: "SIMULATION_FAILURE", message: "Falha controlada solicitada para teste de retry." } : null,
      durationMs: 5 + index * 3,
    };
  });
  if (forcedFailure) return { finalStatus: failureStatus, outputData: null, errorData: { code: "SIMULATION_FAILURE", message: "A execução foi interrompida por uma falha controlada de simulação.", retryable: failureStatus === "falha" }, steps };
  return { finalStatus: "concluida", outputData: { simulation: true, nodesProcessed: steps.length, externalRequests: 0, message: "Workflow processado somente em modo de simulação." }, errorData: null, steps };
}

function buildWorkflowExecutionAuditLog(input: { executionId: number; workflowId: number; actorUserId: number; action: "queue" | "complete" | "fail" | "dead_letter" | "retry"; beforeData: Record<string, unknown> | null; afterData: Record<string, unknown> | null }) {
  return { resourceType: "workflow_execution", resourceId: input.executionId, action: `workflow_execution.${input.action}`, actorUserId: input.actorUserId, beforeData: { workflowId: input.workflowId, ...input.beforeData }, afterData: input.afterData };
}

async function processSimulatedWorkflowExecution(executionId: number, actorUserId: number) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const execution = (await tx.select().from(workflowExecutions).where(eq(workflowExecutions.id, executionId)).limit(1))[0];
    if (!execution) throw new Error("Execução não encontrada.");
    if (execution.mode !== "simulacao") throw new Error("Este executor aceita somente execuções em modo de simulação.");
    if (execution.status !== "pendente") return { executionId, status: execution.status, skipped: true };
    const version = execution.workflowVersionId ? (await tx.select().from(workflowVersions).where(eq(workflowVersions.id, execution.workflowVersionId)).limit(1))[0] : null;
    if (!version) throw new Error("A versão do workflow desta execução não foi encontrada.");
    const attempt = execution.attempts + 1;
    const now = new Date();
    const plan = buildSimulatedExecutionPlan(version.definition, execution.inputData, attempt, execution.maxAttempts);
    await tx.update(workflowExecutions).set({ status: "em_execucao", attempts: attempt, startedAt: now }).where(eq(workflowExecutions.id, executionId));
    await tx.insert(integrationLogs).values({ executionId, workflowId: execution.workflowId, level: "info", source: "workflow.executor.simulacao", message: "Execução retirada da fila para processamento controlado.", requestData: { mode: "simulacao", attempt, externalRequests: 0 }, retryAttempt: attempt - 1 });
    for (const step of plan.steps) {
      await tx.insert(workflowExecutionSteps).values({ executionId, nodeId: step.nodeId, nodeType: step.nodeType, status: step.status, inputData: { simulation: true }, outputData: step.outputData, errorData: step.errorData, durationMs: step.durationMs, startedAt: now, completedAt: new Date(now.getTime() + step.durationMs) });
    }
    const completedAt = new Date(now.getTime() + plan.steps.reduce((total, step) => total + step.durationMs, 0));
    await tx.update(workflowExecutions).set({ status: plan.finalStatus, outputData: plan.outputData, errorData: plan.errorData, completedAt, nextAttemptAt: plan.finalStatus === "falha" ? new Date(completedAt.getTime() + 60_000) : null }).where(eq(workflowExecutions.id, executionId));
    const level = plan.finalStatus === "concluida" ? "sucesso" : "erro";
    const action = plan.finalStatus === "concluida" ? "complete" : plan.finalStatus === "dead_letter" ? "dead_letter" : "fail";
    await tx.insert(integrationLogs).values({ executionId, workflowId: execution.workflowId, level, source: "workflow.executor.simulacao", message: plan.finalStatus === "concluida" ? "Execução simulada concluída sem chamadas externas." : "Execução simulada finalizada com falha controlada.", responseData: plan.outputData, retryAttempt: attempt - 1, errorCode: plan.errorData?.code as string | undefined });
    await tx.insert(auditLogs).values(buildWorkflowExecutionAuditLog({ executionId, workflowId: execution.workflowId, actorUserId, action, beforeData: { status: "pendente", attempts: execution.attempts }, afterData: { status: plan.finalStatus, attempts: attempt, simulationOnly: true } }));
    return { executionId, status: plan.finalStatus, attempts: attempt, outputData: plan.outputData, errorData: plan.errorData };
  });
}

export async function executeSimulatedWorkflow(input: { workflowId: number; actorUserId: number; inputData?: Record<string, unknown> | null; attemptsBefore?: number; retrySourceExecutionId?: number }) {
  const db = await requireDb();
  const queued = await db.transaction(async tx => {
    const workflow = (await tx.select().from(workflows).where(eq(workflows.id, input.workflowId)).limit(1))[0];
    if (!workflow) throw new Error("Workflow não encontrado.");
    if (!workflow.simulationOnly) throw new Error("Esta entrega executa somente workflows em modo de simulação.");
    if (!workflow.active) throw new Error("Publique e ative o workflow antes de executar uma simulação.");
    const version = (await tx.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, input.workflowId), eq(workflowVersions.version, workflow.currentVersion))).limit(1))[0];
    if (!version) throw new Error("A versão atual do workflow não foi encontrada.");
    const validation = validateWorkflowDefinition(version.definition, { forPublication: true });
    if (!validation.valid) throw new Error(validation.errors.join(" "));
    const attemptsBefore = input.attemptsBefore ?? 0;
    const triggerType = input.retrySourceExecutionId ? "manual_retry" : "manual";
    const [created] = await tx.insert(workflowExecutions).values({ workflowId: input.workflowId, workflowVersionId: version.id, triggerType, mode: "simulacao", status: "pendente", idempotencyKey: `${triggerType}-${nanoid(18)}`, inputData: { simulation: true, ...(input.inputData ?? {}), ...(input.retrySourceExecutionId ? { reprocessedFromExecutionId: input.retrySourceExecutionId } : {}) }, attempts: attemptsBefore, maxAttempts: 3, retryOfExecutionId: input.retrySourceExecutionId ?? null, initiatedByUserId: input.actorUserId }).$returningId();
    await tx.insert(integrationLogs).values({ executionId: created.id, workflowId: input.workflowId, level: "info", source: "workflow.executor.simulacao", message: input.retrySourceExecutionId ? "Nova tentativa reenfileirada em modo de simulação." : "Execução manual enfileirada em modo de simulação.", requestData: { externalRequests: 0, retrySourceExecutionId: input.retrySourceExecutionId ?? null }, retryAttempt: attemptsBefore });
    await tx.insert(auditLogs).values(buildWorkflowExecutionAuditLog({ executionId: created.id, workflowId: input.workflowId, actorUserId: input.actorUserId, action: "queue", beforeData: null, afterData: { status: "pendente", triggerType, attemptsBefore, simulationOnly: true } }));
    return created.id;
  });
  return processSimulatedWorkflowExecution(queued, input.actorUserId);
}

export async function retrySimulatedWorkflowExecution(input: { executionId: number; actorUserId: number }) {
  const db = await requireDb();
  const source = await db.transaction(async tx => {
    const current = (await tx.select().from(workflowExecutions).where(eq(workflowExecutions.id, input.executionId)).limit(1))[0];
    if (!current) throw new Error("Execução não encontrada.");
    if (current.mode !== "simulacao" || current.status !== "falha") throw new Error("Somente execuções simuladas em falha podem ser reenfileiradas.");
    const existingRetry = (await tx.select().from(workflowExecutions).where(eq(workflowExecutions.retryOfExecutionId, current.id)).limit(1))[0];
    if (existingRetry) throw new Error("Esta falha já foi reprocessada. Use a tentativa mais recente para continuar o ciclo.");
    return current;
  });
  let result: Awaited<ReturnType<typeof executeSimulatedWorkflow>>;
  try {
    result = await executeSimulatedWorkflow({ workflowId: source.workflowId, actorUserId: input.actorUserId, inputData: source.inputData, attemptsBefore: source.attempts, retrySourceExecutionId: source.id });
  } catch (error) {
    if (error instanceof Error && error.message.includes("workflow_executions_retry_source_unique")) throw new Error("Esta falha já foi reprocessada por outra solicitação. Atualize o histórico para usar a tentativa mais recente.");
    throw error;
  }
  await db.transaction(async tx => {
    await tx.insert(integrationLogs).values({ executionId: source.id, workflowId: source.workflowId, level: "aviso", source: "workflow.executor.simulacao", message: "Execução reprocessada em novo registro para preservar etapas e histórico da tentativa anterior.", requestData: { newExecutionId: result.executionId }, retryAttempt: source.attempts });
    await tx.insert(auditLogs).values(buildWorkflowExecutionAuditLog({ executionId: source.id, workflowId: source.workflowId, actorUserId: input.actorUserId, action: "retry", beforeData: { status: source.status, attempts: source.attempts }, afterData: { newExecutionId: result.executionId, nextAttempt: source.attempts + 1, simulationOnly: true } }));
  });
  return result;
}

export async function listSimulatedWorkflowExecutions(input: { workflowId?: number; limit?: number } = {}) {
  const db = await requireDb();
  const filters = [eq(workflowExecutions.mode, "simulacao")];
  if (input.workflowId) filters.push(eq(workflowExecutions.workflowId, input.workflowId));
  return db.select({ execution: workflowExecutions, workflowName: workflows.name, initiatorName: users.name }).from(workflowExecutions).innerJoin(workflows, eq(workflows.id, workflowExecutions.workflowId)).leftJoin(users, eq(users.id, workflowExecutions.initiatedByUserId)).where(and(...filters)).orderBy(desc(workflowExecutions.createdAt)).limit(Math.min(input.limit ?? 50, 100));
}

export async function getSimulatedWorkflowExecution(executionId: number) {
  const db = await requireDb();
  const [execution] = await db.select({ execution: workflowExecutions, workflowName: workflows.name, initiatorName: users.name }).from(workflowExecutions).innerJoin(workflows, eq(workflows.id, workflowExecutions.workflowId)).leftJoin(users, eq(users.id, workflowExecutions.initiatedByUserId)).where(eq(workflowExecutions.id, executionId)).limit(1);
  if (!execution || execution.execution.mode !== "simulacao") throw new Error("Execução simulada não encontrada.");
  const [steps, logs] = await Promise.all([db.select().from(workflowExecutionSteps).where(eq(workflowExecutionSteps.executionId, executionId)).orderBy(desc(workflowExecutionSteps.createdAt)), db.select().from(integrationLogs).where(eq(integrationLogs.executionId, executionId)).orderBy(desc(integrationLogs.createdAt))]);
  return { ...execution, steps, logs };
}

export async function createSimulatedWorkflow(input: { name: string; description?: string | null; actorUserId: number }) {
  const db = await requireDb();
  const definition = createInitialSimulatedWorkflowDefinition();
  return db.transaction(async tx => {
    const [created] = await tx.insert(workflows).values({
      name: input.name.trim(),
      description: input.description?.trim() || null,
      status: "rascunho",
      active: false,
      currentVersion: 1,
      simulationOnly: true,
      createdByUserId: input.actorUserId,
      updatedByUserId: input.actorUserId,
    }).$returningId();
    const [version] = await tx.insert(workflowVersions).values({
      workflowId: created.id,
      version: 1,
      definition,
      validationReport: { valid: true, warnings: ["Workflow criado em modo SIMULAÇÃO / MOCK."] },
      changeSummary: "Versão inicial simulada",
      createdByUserId: input.actorUserId,
    }).$returningId();
    await tx.insert(auditLogs).values(buildWorkflowAuditLog({ workflowId: created.id, actorUserId: input.actorUserId, action: "create", beforeData: null, afterData: { name: input.name.trim(), description: input.description?.trim() || null, status: "rascunho", active: false, version: 1, versionId: version.id, simulationOnly: true } }));
    return { id: created.id, versionId: version.id };
  });
}

export async function listSimulatedWorkflows() {
  const db = await requireDb();
  return db.select({ workflow: workflows, creatorName: users.name }).from(workflows).leftJoin(users, eq(workflows.createdByUserId, users.id)).orderBy(desc(workflows.updatedAt));
}

export async function getSimulatedWorkflow(workflowId: number) {
  const db = await requireDb();
  const [workflow, versions] = await Promise.all([
    db.select({ workflow: workflows, creatorName: users.name }).from(workflows).leftJoin(users, eq(workflows.createdByUserId, users.id)).where(eq(workflows.id, workflowId)).limit(1),
    db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, workflowId)).orderBy(desc(workflowVersions.version)),
  ]);
  if (!workflow[0]) throw new Error("Workflow não encontrado.");
  return { ...workflow[0], versions };
}

export async function updateSimulatedWorkflow(input: { workflowId: number; name: string; description?: string | null; definition?: unknown; changeSummary?: string | null; actorUserId: number; organizationId?: number }, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = authorization ? await lockConfigurationPermission(tx, input.actorUserId, authorization, "workflow.edit") : undefined;
    if (check && input.organizationId === undefined) throw new TRPCError({ code: "BAD_REQUEST", message: "Organização obrigatória." });
    const before = (await tx.select().from(workflows).where(eq(workflows.id, input.workflowId)).limit(1).for("update"))[0];
    if (check) {
      const [scope] = await tx.select({ organizationId: workflowTenantScopes.organizationId }).from(workflowTenantScopes)
        .where(eq(workflowTenantScopes.workflowId, input.workflowId)).limit(1).for("share");
      if (!scope || scope.organizationId !== input.organizationId) throw new TRPCError({ code: "FORBIDDEN", message: "Workflow fora da organização autorizada." });
      await check(input.organizationId);
    }
    if (!before) throw new Error("Workflow não encontrado.");
    if (!before.simulationOnly) throw new Error("Esta entrega permite editar somente workflows em modo de simulação.");
    const latestVersion = (await tx.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, input.workflowId), eq(workflowVersions.version, before.currentVersion))).limit(1))[0];
    if (!latestVersion) throw new Error("A versão atual do workflow não foi encontrada.");
    const nextDefinition = input.definition === undefined ? normalizeWorkflowDefinition(latestVersion.definition) : normalizeWorkflowDefinition(input.definition);
    const validationReport = validateWorkflowDefinition(nextDefinition);
    if (!validationReport.valid) throw new Error(validationReport.errors.join(" "));
    const nextVersion = before.currentVersion + 1;
    const name = input.name.trim();
    const description = input.description?.trim() || null;
    const changeSummary = input.changeSummary?.trim() || "Metadados atualizados em modo de simulação";
    if (check) await check(input.organizationId);
    await tx.update(workflows).set({ name, description, currentVersion: nextVersion, updatedByUserId: input.actorUserId }).where(eq(workflows.id, input.workflowId));
    const [createdVersion] = await tx.insert(workflowVersions).values({
      workflowId: input.workflowId,
      version: nextVersion,
      definition: nextDefinition,
      validationReport,
      changeSummary,
      createdByUserId: input.actorUserId,
    }).$returningId();
    await tx.insert(auditLogs).values(buildWorkflowAuditLog({ workflowId: input.workflowId, actorUserId: input.actorUserId, action: "update_versioned", beforeData: { name: before.name, description: before.description, currentVersion: before.currentVersion }, afterData: { name, description, currentVersion: nextVersion, versionId: createdVersion.id, changeSummary } }));
    return { id: input.workflowId, versionId: createdVersion.id, version: nextVersion };
  });
}

export async function setSimulatedWorkflowActive(input: { workflowId: number; active: boolean; actorUserId: number }) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const before = (await tx.select().from(workflows).where(eq(workflows.id, input.workflowId)).limit(1))[0];
    if (!before) throw new Error("Workflow não encontrado.");
    if (!before.simulationOnly) throw new Error("Esta entrega permite alterar somente workflows em modo de simulação.");
    const latestVersion = (await tx.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, input.workflowId), eq(workflowVersions.version, before.currentVersion))).limit(1))[0];
    if (input.active) {
      const validation = validateWorkflowDefinition(latestVersion?.definition, { forPublication: true });
      if (!validation.valid) throw new Error(validation.errors.join(" "));
    }
    const now = new Date();
    const patch = input.active
      ? { status: "publicado" as const, active: true, publishedAt: before.publishedAt ?? now, updatedByUserId: input.actorUserId }
      : { active: false, updatedByUserId: input.actorUserId };
    await tx.update(workflows).set(patch).where(eq(workflows.id, input.workflowId));
    await tx.insert(auditLogs).values(buildWorkflowAuditLog({ workflowId: input.workflowId, actorUserId: input.actorUserId, action: input.active ? "publish_activate" : "deactivate", beforeData: { status: before.status, active: before.active, publishedAt: before.publishedAt?.toISOString() ?? null }, afterData: { status: input.active ? "publicado" : before.status, active: input.active, publishedAt: input.active ? (before.publishedAt ?? now).toISOString() : before.publishedAt?.toISOString() ?? null } }));
  });
}

export async function deleteSimulatedWorkflow(input: { workflowId: number; actorUserId: number; organizationId?: number }, authorization?: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = authorization ? await lockConfigurationPermission(tx, input.actorUserId, authorization, "workflow.delete") : undefined;
    if (check && input.organizationId === undefined) throw new TRPCError({ code: "BAD_REQUEST", message: "Organização obrigatória." });
    const before = (await tx.select().from(workflows).where(eq(workflows.id, input.workflowId)).limit(1).for("update"))[0];
    if (check) {
      const [scope] = await tx.select({ organizationId: workflowTenantScopes.organizationId }).from(workflowTenantScopes)
        .where(eq(workflowTenantScopes.workflowId, input.workflowId)).limit(1).for("share");
      if (!scope || scope.organizationId !== input.organizationId) throw new TRPCError({ code: "FORBIDDEN", message: "Workflow fora da organização autorizada." });
      await check(input.organizationId);
    }
    if (!before) throw new Error("Workflow não encontrado.");
    if (!before.simulationOnly) throw new Error("Esta entrega permite excluir somente workflows em modo de simulação.");
    await tx.delete(workflows).where(eq(workflows.id, input.workflowId));
    await tx.insert(auditLogs).values(buildWorkflowAuditLog({ workflowId: input.workflowId, actorUserId: input.actorUserId, action: "delete", beforeData: { name: before.name, description: before.description, status: before.status, active: before.active, currentVersion: before.currentVersion, simulationOnly: before.simulationOnly }, afterData: null }));
  });
}

export async function getSimulatedIntegrationMetrics() {
  const db = await requireDb();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [activeRows, connectionRows, executionRows] = await Promise.all([
    db.select({ total: count() }).from(workflows).where(and(eq(workflows.active, true), eq(workflows.simulationOnly, true))),
    db.select({ total: count() }).from(integrationConnections).where(and(eq(integrationConnections.simulationOnly, true), eq(integrationConnections.active, true))),
    db.select({ status: workflowExecutions.status, startedAt: workflowExecutions.startedAt, completedAt: workflowExecutions.completedAt }).from(workflowExecutions).where(and(eq(workflowExecutions.mode, "simulacao"), gte(workflowExecutions.createdAt, since))),
  ]);
  const completed = executionRows.filter(row => row.status === "concluida");
  const errored = executionRows.filter(row => ["falha", "dead_letter"].includes(row.status));
  const durations = completed.flatMap(row => row.startedAt && row.completedAt ? [row.completedAt.getTime() - row.startedAt.getTime()] : []);
  return {
    activeWorkflows: Number(activeRows[0]?.total ?? 0),
    registeredConnections: Number(connectionRows[0]?.total ?? 0),
    executionsLast24Hours: executionRows.length,
    successRate: executionRows.length ? Math.round((completed.length / executionRows.length) * 100) : null,
    errorsLast24Hours: errored.length,
    averageDurationMs: durations.length ? Math.round(durations.reduce((total, duration) => total + duration, 0) / durations.length) : null,
  };
}

export async function listIntegrationEventCatalog() {
  const db = await requireDb();
  return db.select().from(integrationEventCatalog).orderBy(integrationEventCatalog.code, integrationEventCatalog.version);
}

function normalizeIntegrationCode(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

export function validateSimulatedEndpoint(value: string | null | undefined) {
  if (!value?.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Informe uma URL HTTPS válida para a conexão simulada."); }
  if (url.protocol !== "https:") throw new Error("Conexões simuladas aceitam somente URLs HTTPS.");
  const host = url.hostname.toLowerCase();
  const privateIpv4 = /^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || privateIpv4 || host.includes(":")) throw new Error("O endereço informado não é permitido por proteção contra SSRF.");
  return url.toString();
}

export function maskIntegrationData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskIntegrationData);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, /(authorization|cookie|credential|password|secret|token|api.?key)/i.test(key) ? "••••••••" : maskIntegrationData(item)]));
}

function integrationAudit(input: { resourceType: string; resourceId: number; actorUserId: number; action: string; beforeData: Record<string, unknown> | null; afterData: Record<string, unknown> | null }) {
  return { resourceType: input.resourceType, resourceId: input.resourceId, action: input.action, actorUserId: input.actorUserId, beforeData: input.beforeData, afterData: input.afterData };
}

export async function listSimulatedIntegrationConnections() {
  const db = await requireDb();
  return db.select().from(integrationConnections).where(eq(integrationConnections.simulationOnly, true)).orderBy(desc(integrationConnections.updatedAt));
}

export async function createSimulatedIntegrationConnection(input: { code: string; name: string; description?: string | null; connectionType: string; baseUrl?: string | null; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const code = normalizeIntegrationCode(input.code);
  if (code.length < 3) throw new Error("O código da conexão deve ter ao menos 3 caracteres válidos.");
  const baseUrl = validateSimulatedEndpoint(input.baseUrl);
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "integrations.manage");
    await check();
    const [created] = await tx.insert(integrationConnections).values({ code, name: input.name.trim(), description: input.description?.trim() || null, connectionType: input.connectionType.trim(), environment: "simulacao", baseUrl, active: false, simulationOnly: true, configuration: { mode: "SIMULAÇÃO / MOCK", delivery: "desativada", ssrfValidation: true }, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId }).$returningId();
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_connection", resourceId: created.id, actorUserId: input.actorUserId, action: "create_simulation", beforeData: null, afterData: { code, name: input.name.trim(), connectionType: input.connectionType.trim(), baseUrl, active: false, simulationOnly: true } }));
    return { id: created.id };
  });
}

export function getAlrtHomologationConnectionDefaults() {
  return {
    code: "despacho-alrt-homologacao",
    name: "Despacho ALRT — Eventos",
    description: "Referência de homologação para o endpoint de eventos do Despacho ALRT. O cadastro não realiza chamadas HTTP nem habilita processamento produtivo.",
    connectionType: "http_eventos_referencia",
    environment: "homologacao",
    baseUrl: "https://despachoalrt-hjwc4f8q.manus.space/eventos",
    configuration: { mode: "HOMOLOGAÇÃO / MOCK", delivery: "desativada", externalRequestsEnabled: false, authentication: "pendente", endpointReachability: "nao_verificada" },
  } as const;
}

export async function activateAlrtHomologationConnection(input: { actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const defaults = getAlrtHomologationConnectionDefaults();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "integrations.manage");
    await check();
    const before = (await tx.select().from(integrationConnections).where(eq(integrationConnections.code, defaults.code)).limit(1).for("update"))[0];
    await check();
    if (before && !before.simulationOnly) throw new Error("A conexão ALRT existente não é de homologação simulada e não pode ser alterada por esta ação.");
    let connectionId: number;
    if (before) {
      await tx.update(integrationConnections).set({ name: defaults.name, description: defaults.description, connectionType: defaults.connectionType, environment: defaults.environment, baseUrl: defaults.baseUrl, active: true, simulationOnly: true, configuration: defaults.configuration, updatedByUserId: input.actorUserId }).where(eq(integrationConnections.id, before.id));
      connectionId = before.id;
    } else {
      const [created] = await tx.insert(integrationConnections).values({ ...defaults, active: true, simulationOnly: true, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId }).$returningId();
      connectionId = created.id;
    }
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_connection", resourceId: connectionId, actorUserId: input.actorUserId, action: before ? "reactivate_homologation_reference" : "create_homologation_reference", beforeData: before ? { code: before.code, baseUrl: before.baseUrl, active: before.active, environment: before.environment, simulationOnly: before.simulationOnly } : null, afterData: { ...defaults, active: true, simulationOnly: true } }));
    return { id: connectionId, created: !before, active: true, simulationOnly: true, externalRequestsEnabled: false };
  });
}

export async function approveAlrtProductionReadiness(input: { actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const defaults = getAlrtHomologationConnectionDefaults();
  return db.transaction(async tx => {
    const actor = await lockConfigurationActor(tx, input.actorUserId, authorization);
    const { lockGlobalIntegrationApproval } = await import("./accessControl");
    const checkAdmin = await lockGlobalIntegrationApproval(tx, actor);
    const before = (await tx.select().from(integrationConnections).where(eq(integrationConnections.code, defaults.code)).limit(1).for("update"))[0];
    await assertMutationTarget(tx, undefined, undefined, undefined, authorization.session);
    checkAdmin();
    if (!before || !before.simulationOnly) throw new Error("A referência de homologação ALRT não está disponível para pré-aprovação.");
    const previousConfiguration = before.configuration ?? {};
    const approvedAt = new Date().toISOString();
    const productionReadiness = {
      state: "aguardando_homologacao",
      approvedByAdministrator: true,
      approvedAt,
      direction: "alrt_to_axe",
      activationAllowed: false,
      externalRequestsEnabled: false,
      pending: ["contrato de evento versionado", "credencial produtiva", "homologação autenticada", "monitoramento e chave de desligamento"],
    };
    const configuration = { ...previousConfiguration, productionReadiness };
    await tx.update(integrationConnections).set({ configuration, active: true, simulationOnly: true, updatedByUserId: input.actorUserId }).where(eq(integrationConnections.id, before.id));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_connection", resourceId: before.id, actorUserId: input.actorUserId, action: "production_preapproval_recorded", beforeData: { simulationOnly: before.simulationOnly, active: before.active, productionReadiness: (previousConfiguration as Record<string, unknown>).productionReadiness ?? null }, afterData: { simulationOnly: true, active: true, productionReadiness } }));
    return { id: before.id, approvedAt, simulationOnly: true, externalRequestsEnabled: false, activationAllowed: false };
  });
}

export async function isAlrtIngressAdministrativelyApproved() {
  const db = await requireDb();
  const connection = (await db.select({ configuration: integrationConnections.configuration }).from(integrationConnections).where(eq(integrationConnections.code, getAlrtHomologationConnectionDefaults().code)).limit(1))[0];
  const configuration = connection?.configuration;
  if (!configuration || typeof configuration !== "object") return false;
  const readiness = (configuration as { productionReadiness?: { approvedByAdministrator?: unknown; activationAllowed?: unknown } }).productionReadiness;
  return readiness?.approvedByAdministrator === true && readiness.activationAllowed === false;
}

export async function updateSimulatedIntegrationConnection(input: { connectionId: number; code: string; name: string; description?: string | null; connectionType: string; baseUrl?: string | null; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const code = normalizeIntegrationCode(input.code);
  if (code.length < 3) throw new Error("O código da conexão deve ter ao menos 3 caracteres válidos.");
  const baseUrl = validateSimulatedEndpoint(input.baseUrl);
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "integrations.manage");
    await check();
    const before = (await tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId)).limit(1).for("update"))[0];
    await check();
    if (!before?.simulationOnly) throw new Error("Conexão simulada não encontrada.");
    await tx.update(integrationConnections).set({ code, name: input.name.trim(), description: input.description?.trim() || null, connectionType: input.connectionType.trim(), baseUrl, active: false, updatedByUserId: input.actorUserId }).where(eq(integrationConnections.id, input.connectionId));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_connection", resourceId: input.connectionId, actorUserId: input.actorUserId, action: "update_simulation", beforeData: { code: before.code, name: before.name, baseUrl: before.baseUrl, active: before.active }, afterData: { code, name: input.name.trim(), baseUrl, active: false, simulationOnly: true } }));
  });
}

export async function deleteSimulatedIntegrationConnection(input: { connectionId: number; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "integrations.manage");
    await check();
    const before = (await tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId)).limit(1).for("update"))[0];
    await check();
    if (!before?.simulationOnly) throw new Error("Conexão simulada não encontrada.");
    await tx.delete(integrationConnections).where(eq(integrationConnections.id, input.connectionId));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_connection", resourceId: input.connectionId, actorUserId: input.actorUserId, action: "delete_simulation", beforeData: { code: before.code, name: before.name, baseUrl: before.baseUrl, simulationOnly: true }, afterData: null }));
  });
}

export async function listSimulatedIntegrationWebhooks() {
  const db = await requireDb();
  return db.select({ webhook: integrationWebhooks, workflowName: workflows.name }).from(integrationWebhooks).leftJoin(workflows, eq(workflows.id, integrationWebhooks.workflowId)).where(eq(integrationWebhooks.simulationOnly, true)).orderBy(desc(integrationWebhooks.updatedAt));
}

export async function createSimulatedIntegrationWebhook(input: { name: string; method: string; path: string; workflowId?: number | null; allowedIps?: string[] | null; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  const path = input.path.trim();
  if (!/^\/[a-z0-9/_-]*$/i.test(path)) throw new Error("O caminho do webhook deve começar com / e conter somente letras, números, _ ou -.");
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "webhook.manage");
    await check();
    const [created] = await tx.insert(integrationWebhooks).values({ name: input.name.trim(), method: input.method.toUpperCase(), path, workflowId: input.workflowId ?? null, allowedIps: input.allowedIps?.filter(Boolean) ?? null, active: false, simulationOnly: true, timeoutMs: 15000, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId }).$returningId();
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_webhook", resourceId: created.id, actorUserId: input.actorUserId, action: "create_simulation", beforeData: null, afterData: { name: input.name.trim(), method: input.method.toUpperCase(), path, workflowId: input.workflowId ?? null, active: false, simulationOnly: true } }));
    return { id: created.id };
  });
}

export async function deleteSimulatedIntegrationWebhook(input: { webhookId: number; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "webhook.manage");
    await check();
    const before = (await tx.select().from(integrationWebhooks).where(eq(integrationWebhooks.id, input.webhookId)).limit(1).for("update"))[0];
    await check();
    if (!before?.simulationOnly) throw new Error("Webhook simulado não encontrado.");
    await tx.delete(integrationWebhooks).where(eq(integrationWebhooks.id, input.webhookId));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_webhook", resourceId: input.webhookId, actorUserId: input.actorUserId, action: "delete_simulation", beforeData: { name: before.name, path: before.path, method: before.method, simulationOnly: true }, afterData: null }));
  });
}

export async function listSimulatedIntegrationCredentials() {
  const db = await requireDb();
  return db.select({ id: integrationCredentials.id, name: integrationCredentials.name, credentialType: integrationCredentials.credentialType, environment: integrationCredentials.environment, description: integrationCredentials.description, maskedSummary: integrationCredentials.maskedSummary, keyVersion: integrationCredentials.keyVersion, expiresAt: integrationCredentials.expiresAt, active: integrationCredentials.active, simulationOnly: integrationCredentials.simulationOnly, createdAt: integrationCredentials.createdAt, updatedAt: integrationCredentials.updatedAt }).from(integrationCredentials).where(eq(integrationCredentials.simulationOnly, true)).orderBy(desc(integrationCredentials.updatedAt));
}

export async function createSimulatedIntegrationCredential(input: { name: string; credentialType: string; description?: string | null; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "credentials.manage");
    await check();
    const [created] = await tx.insert(integrationCredentials).values({ name: input.name.trim(), credentialType: input.credentialType.trim(), environment: "simulacao", description: input.description?.trim() || null, maskedSummary: "SIMULAÇÃO / MOCK — nenhum segredo fornecido", encryptedPayload: null, keyVersion: "placeholder-v1", active: false, simulationOnly: true, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId }).$returningId();
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_credential", resourceId: created.id, actorUserId: input.actorUserId, action: "create_placeholder", beforeData: null, afterData: { name: input.name.trim(), credentialType: input.credentialType.trim(), maskedSummary: "SIMULAÇÃO / MOCK", encryptedPayloadStored: false, simulationOnly: true } }));
    return { id: created.id };
  });
}

export async function deleteSimulatedIntegrationCredential(input: { credentialId: number; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "credentials.manage");
    await check();
    const before = (await tx.select().from(integrationCredentials).where(eq(integrationCredentials.id, input.credentialId)).limit(1).for("update"))[0];
    await check();
    if (!before?.simulationOnly) throw new Error("Credencial simulada não encontrada.");
    await tx.delete(integrationCredentials).where(eq(integrationCredentials.id, input.credentialId));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "integration_credential", resourceId: input.credentialId, actorUserId: input.actorUserId, action: "delete_placeholder", beforeData: { name: before.name, credentialType: before.credentialType, maskedSummary: before.maskedSummary, encryptedPayloadStored: Boolean(before.encryptedPayload) }, afterData: null }));
  });
}

export async function listSanitizedIntegrationLogs(input: { limit?: number; workflowId?: number; level?: "info" | "aviso" | "erro" } = {}) {
  const db = await requireDb();
  const filters = [];
  if (input.workflowId) filters.push(eq(integrationLogs.workflowId, input.workflowId));
  if (input.level) filters.push(eq(integrationLogs.level, input.level));
  const rows = await db.select().from(integrationLogs).where(filters.length ? and(...filters) : undefined).orderBy(desc(integrationLogs.createdAt)).limit(Math.min(input.limit ?? 100, 200));
  return rows.map(row => ({ ...row, requestData: maskIntegrationData(row.requestData), responseData: maskIntegrationData(row.responseData) }));
}

export async function listImportedOpenapiSpecs() {
  const db = await requireDb();
  return db.select({ spec: integrationOpenapiSpecs, creatorName: users.name }).from(integrationOpenapiSpecs).leftJoin(users, eq(users.id, integrationOpenapiSpecs.createdByUserId)).where(eq(integrationOpenapiSpecs.simulationOnly, true)).orderBy(desc(integrationOpenapiSpecs.updatedAt));
}

export async function getImportedOpenapiSpec(specId: number) {
  const db = await requireDb();
  const spec = (await db.select({ spec: integrationOpenapiSpecs, creatorName: users.name }).from(integrationOpenapiSpecs).leftJoin(users, eq(users.id, integrationOpenapiSpecs.createdByUserId)).where(eq(integrationOpenapiSpecs.id, specId)).limit(1))[0];
  if (!spec?.spec.simulationOnly) throw new Error("Especificação OpenAPI simulada não encontrada.");
  const operations = await db.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.specId, specId)).orderBy(integrationOpenapiOperations.path, integrationOpenapiOperations.method);
  return { ...spec, operations };
}

export async function importSimulatedOpenapiSpec(input: { document: string; format: "auto" | "json" | "yaml"; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const parsed = parseOpenapiDocument(input.document, input.format);
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "apidocs.test");
    await check();
    const [created] = await tx.insert(integrationOpenapiSpecs).values({ name: parsed.name, apiVersion: parsed.apiVersion, openapiVersion: parsed.openapiVersion, description: parsed.description, sourceType: "importado", importFormat: parsed.importFormat, document: parsed.document, operationCount: parsed.operations.length, simulationOnly: true, createdByUserId: input.actorUserId }).$returningId();
    await tx.insert(integrationOpenapiOperations).values(parsed.operations.map(operation => ({ specId: created.id, operationKey: operation.operationKey, method: operation.method, path: operation.path, summary: operation.summary, description: operation.description, tags: operation.tags, parameters: operation.parameters, requestBody: operation.requestBody, responses: operation.responses, security: operation.security, simulationOnly: true })));
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "openapi_spec", resourceId: created.id, actorUserId: input.actorUserId, action: "import_simulation", beforeData: null, afterData: { name: parsed.name, apiVersion: parsed.apiVersion, openapiVersion: parsed.openapiVersion, importFormat: parsed.importFormat, operationCount: parsed.operations.length, simulationOnly: true, externalRequests: 0 } }));
    return { specId: created.id, operationCount: parsed.operations.length };
  });
}

export async function generateSimulatedConnectorFromOpenapiOperation(input: { operationId: number; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "apidocs.test");
    const checkAdditional = await lockConfigurationPermission(tx, input.actorUserId, authorization, "integrations.manage");
    await check(); await checkAdditional();
    const operation = (await tx.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.id, input.operationId)).limit(1).for("update"))[0];
    await check(); await checkAdditional();
    if (!operation?.simulationOnly) throw new Error("Operação OpenAPI simulada não encontrada.");
    if (operation.generatedConnectionId) return { connectionId: operation.generatedConnectionId, created: false };
    const spec = (await tx.select().from(integrationOpenapiSpecs).where(eq(integrationOpenapiSpecs.id, operation.specId)).limit(1).for("share"))[0];
    await check(); await checkAdditional();
    if (!spec?.simulationOnly) throw new Error("Especificação OpenAPI simulada não encontrada.");
    const code = normalizeIntegrationCode(`openapi-${operation.specId}-${operation.operationKey}`).slice(0, 100);
    const [connection] = await tx.insert(integrationConnections).values({ code, name: `${spec.name} — ${operation.summary || operation.operationKey}`.slice(0, 180), description: `Conector gerado da operação ${operation.method} ${operation.path} em SIMULAÇÃO / MOCK.`, connectionType: "openapi_simulado", environment: "simulacao", baseUrl: null, active: false, simulationOnly: true, configuration: { mode: "SIMULAÇÃO / MOCK", delivery: "desativada", source: "openapi_import", specId: spec.id, operationId: operation.id, operationKey: operation.operationKey, method: operation.method, path: operation.path, parameters: operation.parameters, requestBody: operation.requestBody, responses: operation.responses, externalRequests: 0 }, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId }).$returningId();
    await tx.update(integrationOpenapiOperations).set({ generatedConnectionId: connection.id }).where(eq(integrationOpenapiOperations.id, operation.id));
    await tx.insert(auditLogs).values([
      integrationAudit({ resourceType: "integration_connection", resourceId: connection.id, actorUserId: input.actorUserId, action: "generate_from_openapi_simulation", beforeData: null, afterData: { code, operationId: operation.id, specId: spec.id, active: false, simulationOnly: true, externalRequests: 0 } }),
      integrationAudit({ resourceType: "openapi_operation", resourceId: operation.id, actorUserId: input.actorUserId, action: "generate_connector_simulation", beforeData: { generatedConnectionId: null }, afterData: { generatedConnectionId: connection.id, simulationOnly: true } }),
    ]);
    return { connectionId: connection.id, created: true };
  });
}

export async function simulateOpenapiOperationTest(input: { operationId: number; actorUserId: number }, authorization: GlobalUserAdministrationAuthorization) {
  const db = await requireDb();
  return db.transaction(async tx => {
    const check = await lockConfigurationPermission(tx, input.actorUserId, authorization, "apidocs.test");
    await check();
    const operation = (await tx.select().from(integrationOpenapiOperations).where(eq(integrationOpenapiOperations.id, input.operationId)).limit(1).for("update"))[0];
    await check();
    if (!operation?.simulationOnly) throw new Error("Operação OpenAPI simulada não encontrada.");
    const response = { mode: "SIMULAÇÃO / MOCK", delivered: false, externalRequests: 0, message: "Teste de contrato concluído sem enviar requisição externa." };
    await tx.insert(integrationLogs).values({ level: "info", source: "openapi.docs.simulacao", message: `Teste simulado de contrato ${operation.method} ${operation.path} concluído sem chamada externa.`, endpoint: `${operation.method} ${operation.path}`, requestData: { operationId: operation.id, simulationOnly: true, externalRequests: 0 }, responseData: response, httpStatus: 202, durationMs: 0, retryAttempt: 0 });
    await tx.insert(auditLogs).values(integrationAudit({ resourceType: "openapi_operation", resourceId: operation.id, actorUserId: input.actorUserId, action: "tryout_simulation", beforeData: null, afterData: { endpoint: `${operation.method} ${operation.path}`, httpStatus: 202, simulationOnly: true, externalRequests: 0 } }));
    return { status: 202, durationMs: 0, response };
  });
}


/**
 * Administrative read-only queue: this never returns storage keys and never
 * requests signed URLs or deletes objects. The caller must enforce Super Admin.
 * Query committed rows without a matching evidence reference as well, since
 * crashes or pre-ledger deletion may leave drift.
 */
export async function listEvidenceReconciliationCandidates(input: {
  page: number;
  pageSize: number;
  state?: "all" | "cleanup_required" | "stale_reserved" | "missing_reference";
  now?: Date;
}) {
  if (!Number.isSafeInteger(input.page) || input.page < 1 || input.page > 10000 ||
      !Number.isSafeInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 100)
    throw new Error("Paginação de conciliação inválida.");
  if (input.state !== undefined && !["all", "cleanup_required", "stale_reserved", "missing_reference"].includes(input.state))
    throw new Error("Filtro de conciliação inválido.");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Data de conciliação inválida.");
  const cutoff = new Date(now.getTime() - EVIDENCE_RESERVATION_STALE_MINUTES * 60_000);
  const db = await requireDb();
  // Correlated EXISTS avoids duplicate pagination rows if a legacy object
  // accidentally has multiple evidence references with the same storage key.
  // Fully qualify the OUTER columns. An unqualified storage_key inside
  // EXISTS resolves to the inner table and silently makes every row "linked".
  const referenceExists = sql<number>`CASE WHEN EXISTS (SELECT 1 FROM incident_evidence AS ie WHERE ie.storage_key = incident_evidence_upload_attempts.storage_key) THEN 1 ELSE 0 END`;
  const incidentExists = sql<number>`CASE WHEN EXISTS (SELECT 1 FROM incidents AS i WHERE i.id = incident_evidence_upload_attempts.incident_id) THEN 1 ELSE 0 END`;
  const byReason = {
    cleanup_required: eq(incidentEvidenceUploadAttempts.state, "cleanup_required"),
    stale_reserved: and(
      eq(incidentEvidenceUploadAttempts.state, "reserved"),
      lt(incidentEvidenceUploadAttempts.updatedAt, cutoff),
    )!,
    missing_reference: and(
      eq(incidentEvidenceUploadAttempts.state, "committed"),
      sql`NOT (${referenceExists})`,
    )!,
  };
  const pending = input.state && input.state !== "all"
    ? byReason[input.state]
    : or(byReason.cleanup_required, byReason.stale_reserved, byReason.missing_reference);
  const [rows, countRows] = await db.transaction(async tx => {
    const rows = await tx.select({
      attemptId: incidentEvidenceUploadAttempts.attemptId,
      incidentId: incidentEvidenceUploadAttempts.incidentId,
      actorUserId: incidentEvidenceUploadAttempts.actorUserId,
      teamId: incidentEvidenceUploadAttempts.teamId,
      state: incidentEvidenceUploadAttempts.state,
      createdAt: incidentEvidenceUploadAttempts.createdAt,
      updatedAt: incidentEvidenceUploadAttempts.updatedAt,
      hasEvidenceReference: referenceExists,
      incidentExists,
    }).from(incidentEvidenceUploadAttempts)
      .where(pending)
      .orderBy(incidentEvidenceUploadAttempts.updatedAt, incidentEvidenceUploadAttempts.attemptId)
      .limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const countRows = await tx.select({ total: count() })
      .from(incidentEvidenceUploadAttempts)
      .where(pending);
    return [rows, countRows] as const;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  return {
    page: input.page, pageSize: input.pageSize,
    state: input.state ?? "all",
    total: Number(countRows[0]?.total ?? 0),
    staleAfterMinutes: EVIDENCE_RESERVATION_STALE_MINUTES,
    rows: rows.map(row => ({
      attemptId: row.attemptId,
      incidentId: row.incidentId,
      actorUserId: row.actorUserId,
      teamId: row.teamId,
      state: row.state,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      // MySQL drivers may return computed 0/1 as strings; Boolean("0")
      // would incorrectly label an orphaned object as still referenced.
      hasEvidenceReference: Number(row.hasEvidenceReference) === 1,
      incidentExists: Number(row.incidentExists) === 1,
      reason: evidenceRecoveryReason({
        state: row.state, updatedAt: row.updatedAt,
        hasEvidenceReference: Number(row.hasEvidenceReference) === 1, now,
      }),
      // No storageKey or signed URL: the queue is for manual review ONLY.
    })),
  };
}

