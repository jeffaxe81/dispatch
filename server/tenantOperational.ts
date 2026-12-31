import { and, count, desc, eq, exists, gte, inArray, isNotNull, isNull, like, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { incidentTenantScopes, vehicleTenantScopes } from "../drizzle/tenantScopeSchema";
import { dashboardSavedFilters, incidents, organizations, teams, users, vehicles, type User } from "../drizzle/schema";
import type { IncidentPriority, IncidentStatus } from "../shared/operations";
import { ENV } from "./_core/env";
import { assertTeamScope, getAccessSnapshot, getPermissionScope, type PermissionCode } from "./accessControl";
import { managedProfileUnavailable } from "./managedProfilePolicy";
import { isCanonicalGlobalScope } from "./accessPolicies";
import { withIncidentStageEntry } from "./incidentStageMetrics";
import { incidentListOrder } from "./incidentListOrder";
import { createIncidentSnapshotPager, MAX_INCIDENT_SNAPSHOT_IDS } from "./incidentSnapshotPager";
import { incidentLiteralSearchPattern } from "./incidentSearchLiteral";
import { fetchIncidentStageSummary } from "./incidentStageSummary";
import { createIncident, createTeam, createVehicle, deleteDashboardFilter, getDb, type IncidentListInput, type OperationalReportInput } from "./db";

type CurrentUser = Pick<User, "id" | "openId" | "role" | "operationalRole" | "teamId" | "active">;
type HeaderRequest = { headers?: Record<string, string | string[] | undefined> };

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  return db;
}

/** Canonical tenant header: no aliases such as 0002, signs or whitespace. */
export function parseTenantHeader(req: HeaderRequest) {
  const raw = req.headers?.["x-organization-id"];
  // A repeated tenant header is ambiguous and must never silently choose
  // the first value. Reject forwarded duplicates before authorization.
  if (Array.isArray(raw)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "O cabeçalho da empresa ativa está duplicado." });
  }
  const value = raw;
  if (value === undefined) return null;
  if (!/^[1-9]\d*$/.test(value)) throw new TRPCError({ code: "BAD_REQUEST", message: "Identificador da empresa ativa é inválido." });
  const tenantId = Number(value);
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Identificador da empresa ativa é inválido." });
  return tenantId;
}

export async function listAuthorizedTenants(user: CurrentUser) {
  const db = await requireDb();
  const snapshot = await getAccessSnapshot(user.id);
  if (managedProfileUnavailable({ role: user.role, openId: user.openId,
    ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: snapshot.hasAssignmentHistory,
    validAssignmentCount: snapshot.assignments.length })) return [];
  const globalAccess = user.role === "admin" || user.openId === ENV.ownerOpenId || snapshot.assignments.some(isCanonicalGlobalScope);
  if (globalAccess) {
    return db.select({ id: organizations.id, code: organizations.code, name: organizations.name }).from(organizations).where(eq(organizations.active, true)).orderBy(organizations.name);
  }

  const ids = new Set<number>();
  for (const assignment of snapshot.assignments) {
    if (assignment.defaultScope !== "global" && assignment.organizationId) ids.add(assignment.organizationId);
  }
  if (user.teamId) {
    const team = (await db.select({ organizationId: teams.organizationId }).from(teams).where(eq(teams.id, user.teamId)).limit(1))[0];
    if (team?.organizationId) ids.add(team.organizationId);
  }
  if (!ids.size) return [];
  return db.select({ id: organizations.id, code: organizations.code, name: organizations.name }).from(organizations).where(and(eq(organizations.active, true), inArray(organizations.id, Array.from(ids)))).orderBy(organizations.name);
}

export async function requireActiveTenant(user: CurrentUser, req: HeaderRequest) {
  if (!user.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  const tenants = await listAuthorizedTenants(user);
  const selected = parseTenantHeader(req);
  if (selected !== null) {
    if (!tenants.some(tenant => tenant.id === selected)) throw new TRPCError({ code: "FORBIDDEN", message: "A empresa selecionada não está autorizada para este usuário." });
    return selected;
  }
  if (tenants.length === 1) return tenants[0].id;
  if (tenants.length > 1) throw new TRPCError({ code: "BAD_REQUEST", message: "Selecione a empresa ativa para continuar." });
  throw new TRPCError({ code: "FORBIDDEN", message: "O usuário não possui empresa autorizada para o escopo operacional." });
}

export async function getTenantSelection(user: CurrentUser, req: HeaderRequest) {
  const tenants = await listAuthorizedTenants(user);
  const requested = parseTenantHeader(req);
  return {
    organizations: tenants,
    activeOrganizationId: requested && tenants.some(tenant => tenant.id === requested) ? requested : tenants.length === 1 ? tenants[0].id : null,
    requiresSelection: tenants.length > 1 && !(requested && tenants.some(tenant => tenant.id === requested)),
  };
}

export async function assertTeamTenant(tenantId: number, teamId: number) {
  const db = await requireDb();
  const team = (await db.select({ id: teams.id, organizationId: teams.organizationId }).from(teams).where(eq(teams.id, teamId)).limit(1))[0];
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Equipe não encontrada." });
  if (team.organizationId !== tenantId) throw new TRPCError({ code: "FORBIDDEN", message: "A equipe pertence a outra empresa." });
  return team;
}

export async function assertVehicleTenant(tenantId: number, vehicleId: number) {
  const db = await requireDb();
  const row = (await db.select({ vehicleId: vehicleTenantScopes.vehicleId }).from(vehicleTenantScopes).where(and(eq(vehicleTenantScopes.vehicleId, vehicleId), eq(vehicleTenantScopes.organizationId, tenantId))).limit(1))[0];
  if (!row) throw new TRPCError({ code: "FORBIDDEN", message: "A viatura pertence a outra empresa ou ainda não possui tenant mapeado." });
}

function incidentTenantListFilters(tenantId: number, input: IncidentListInput) {
  const filters = [eq(incidentTenantScopes.organizationId, tenantId)];
  if (input.search) {
    const pattern = incidentLiteralSearchPattern(input.search);
    filters.push(or(
      sql`${incidents.code} LIKE ${pattern} ESCAPE '!'`,
      sql`${incidents.category} LIKE ${pattern} ESCAPE '!'`,
      sql`${incidents.address} LIKE ${pattern} ESCAPE '!'`,
    )!);
  }
  if (input.status) filters.push(eq(incidents.status, input.status));
  if (input.priority) filters.push(eq(incidents.priority, input.priority));
  if (input.teamId) filters.push(eq(incidents.assignedTeamId, input.teamId));
  if (input.openedFrom) filters.push(gte(incidents.createdAt, input.openedFrom));
  if (input.openedBefore) filters.push(lt(incidents.createdAt, input.openedBefore));
  return and(...filters);
}

export async function listIncidentsForTenant(tenantId: number, input: IncidentListInput) {
  const db = await requireDb();
  const where = incidentTenantListFilters(tenantId, input);
  const [rows, totalRows, stageSummary] = await Promise.all([
    db.select({ incident: incidents, teamCode: teams.code, teamName: teams.name, vehiclePrefix: vehicles.prefix })
      .from(incidents)
      .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
      .leftJoin(teams, and(eq(incidents.assignedTeamId, teams.id), eq(teams.organizationId, tenantId)))
      .leftJoin(vehicleTenantScopes, and(eq(vehicleTenantScopes.vehicleId, incidents.assignedVehicleId), eq(vehicleTenantScopes.organizationId, tenantId)))
      .leftJoin(vehicles, eq(vehicleTenantScopes.vehicleId, vehicles.id))
      .where(where)
      .orderBy(...incidentListOrder(input.sortOrder))
      .limit(input.pageSize)
      .offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(incidents).innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id)).where(where),
    input.status ? fetchIncidentStageSummary(db, where, tenantId) : Promise.resolve(null),
  ]);
  return { rows: await withIncidentStageEntry(db, rows), total: Number(totalRows[0]?.total ?? 0), stageSummary };
}


type TenantIncidentRow = Awaited<ReturnType<typeof listIncidentsForTenant>>["rows"][number];
const incidentAgentPager = createIncidentSnapshotPager<TenantIncidentRow>(row => row.incident.id);

/** Opt-in agent read candidate. The authorized scope is rechecked after every
 * page; the IDs and rows use the same tenant, team and filter predicates. */
export async function listIncidentSnapshotForAgent(tenantId: number, input: IncidentListInput & { teamId: number }, authorize: () => Promise<string>, cursor?: string) {
  const db = await requireDb();
  const where = incidentTenantListFilters(tenantId, input);
  const teamScope = and(eq(incidents.assignedTeamId, teams.id), eq(teams.organizationId, tenantId), eq(teams.active, true));
  const result = await incidentAgentPager.page({
    authorize,
    selectIds: async () => (await db.select({ id: incidents.id }).from(incidents)
      .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
      .innerJoin(teams, teamScope).where(where)
      .orderBy(...incidentListOrder(input.sortOrder)).limit(MAX_INCIDENT_SNAPSHOT_IDS + 1)).map(row => row.id),
    selectRows: async ids => {
      const rows = await db.select({ incident: incidents, teamCode: teams.code, teamName: teams.name, vehiclePrefix: vehicles.prefix })
        .from(incidents)
        .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
        .innerJoin(teams, teamScope)
        .leftJoin(vehicleTenantScopes, and(eq(vehicleTenantScopes.vehicleId, incidents.assignedVehicleId), eq(vehicleTenantScopes.organizationId, tenantId)))
        .leftJoin(vehicles, eq(vehicleTenantScopes.vehicleId, vehicles.id))
        .where(and(where, inArray(incidents.id, [...ids])));
      return withIncidentStageEntry(db, rows);
    },
  }, input.pageSize, cursor);
  return { ...result, stageSummary: null };
}

export async function getIncidentForTenant(tenantId: number, incidentId: number) {
  const db = await requireDb();
  return (await db.select({ incident: incidents, teamCode: teams.code, teamName: teams.name, vehiclePrefix: vehicles.prefix })
    .from(incidents)
    .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
    .leftJoin(teams, and(eq(incidents.assignedTeamId, teams.id), eq(teams.organizationId, tenantId)))
    .leftJoin(vehicleTenantScopes, and(eq(vehicleTenantScopes.vehicleId, incidents.assignedVehicleId), eq(vehicleTenantScopes.organizationId, tenantId)))
      .leftJoin(vehicles, eq(vehicleTenantScopes.vehicleId, vehicles.id))
    .where(and(eq(incidents.id, incidentId), eq(incidentTenantScopes.organizationId, tenantId)))
    .limit(1))[0];
}

/** Resolve only persisted occurrence codes owned by the selected tenant. */
export async function getIncidentByCodeForTenant(tenantId: number, code: string) {
  const db = await requireDb();
  return (await db.select({ incident: incidents })
    .from(incidents)
    .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
    .where(and(eq(incidents.code, code), eq(incidentTenantScopes.organizationId, tenantId)))
    .limit(1))[0]?.incident;
}

export async function createIncidentForTenant(tenantId: number, input: Omit<Parameters<typeof createIncident>[0], "organizationId">) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0)
    throw new TRPCError({ code: "FORBIDDEN", message: "Tenant operacional inválido." });
  return createIncident({ ...input, organizationId: tenantId });
}

/**
 * Build a predicate from the actual permission grants, not the actor's
 * legacy role alone. Apply the unit/team restrictions when SQL reads the
 * rows, so a team moved after authorization cannot leak into the result.
 * undefined means integral tenant scope; a false predicate means no scope.
 */
export async function resolveTenantTeamReadScope(user: CurrentUser, tenantId: number, permission: PermissionCode): Promise<SQL | undefined> {
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  const integral = !usesDynamicRoles || grants.some(grant => isCanonicalGlobalScope(grant) ||
    (grant.defaultScope === "organizacao" && grant.organizationId === tenantId &&
      grant.organizationalUnitId === null && grant.teamId === null));
  const dynamicScope = integral ? undefined : or(...grants.flatMap(grant => {
    // getPermissionScope has already rejected invalid scope assignments.
    if (grant.defaultScope === "global" ||
        (grant.organizationId !== null && grant.organizationId !== tenantId)) return [];
    const conditions: SQL[] = [];
    if (grant.organizationalUnitId !== null) conditions.push(eq(teams.organizationalUnitId, grant.organizationalUnitId));
    if (grant.teamId !== null) conditions.push(eq(teams.id, grant.teamId));
    const predicate = and(...conditions);
    return predicate ? [predicate] : [];
  })) ?? sql`0 = 1`;
  if (user.operationalRole === "agente") {
    if (!user.teamId) return sql`0 = 1`;
    await assertTeamScope(user, user.teamId, permission, tenantId);
    return and(eq(teams.id, user.teamId), dynamicScope);
  }
  return dynamicScope;
}

export async function listTeamsForTenant(tenantId: number, teamScope?: number | SQL) {
  const db = await requireDb();
  const scope = typeof teamScope === "number" ? eq(teams.id, teamScope) : teamScope;
  const where = and(eq(teams.active, true), eq(teams.organizationId, tenantId), scope);
  // A historical vehicle/team association is not a tenant grant. Restrict
  // the nullable join itself so teams without a visible vehicle stay visible
  // and foreign/unscoped vehicles cannot expose metadata or multiply rows.
  const visibleVehicle = exists(db.select({ id: vehicleTenantScopes.vehicleId })
    .from(vehicleTenantScopes)
    .where(and(eq(vehicleTenantScopes.vehicleId, vehicles.id), eq(vehicleTenantScopes.organizationId, tenantId))));
  return db.select({ team: teams, vehiclePrefix: vehicles.prefix, vehicleType: vehicles.type, vehicleStatus: vehicles.status })
    .from(teams).leftJoin(vehicles, and(eq(vehicles.teamId, teams.id), visibleVehicle))
    .where(where).orderBy(teams.code);
}

export async function createTeamForTenant(tenantId: number, input: Omit<Parameters<typeof createTeam>[0], "organizationId"> & { organizationId?: number | null }) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0 ||
      (input.organizationId != null && input.organizationId !== tenantId))
    throw new TRPCError({ code: "FORBIDDEN", message: "Não é permitido criar equipe em outra empresa." });
  return createTeam({ ...input, organizationId: tenantId });
}

export async function listVehiclesForTenant(tenantId: number, teamScope?: SQL) {
  const db = await requireDb();
  // Retain the owned vehicle, but hide any historical foreign team
  // reference (including its ID) rather than exposing it through the DTO.
  const rows = await db.select({ vehicle: vehicles, visibleTeamId: teams.id, teamCode: teams.code, teamName: teams.name })
    .from(vehicles)
    .innerJoin(vehicleTenantScopes, eq(vehicleTenantScopes.vehicleId, vehicles.id))
    .leftJoin(teams, and(eq(vehicles.teamId, teams.id), eq(teams.organizationId, tenantId)))
    // Restricted grants require a currently visible team; unassigned and
    // historical foreign links are visible only to integral tenant grants.
    .where(and(eq(vehicleTenantScopes.organizationId, tenantId),
      teamScope === undefined ? undefined : and(isNotNull(teams.id), teamScope)))
    .orderBy(vehicles.prefix);
  return rows.map(({ visibleTeamId, vehicle, ...rest }) => ({
    ...rest, vehicle: { ...vehicle, teamId: visibleTeamId ?? null },
  }));
}

export async function createVehicleForTenant(tenantId: number, input: Omit<Parameters<typeof createVehicle>[0], "organizationId">) {
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0)
    throw new TRPCError({ code: "FORBIDDEN", message: "Tenant operacional inválido." });
  return createVehicle({ ...input, organizationId: tenantId });
}

export async function getDashboardDataForTenant(tenantId: number, teamScope?: number | SQL) {
  const db = await requireDb();
  if (typeof teamScope === "number") await assertTeamTenant(tenantId, teamScope);
  const activeStatuses: IncidentStatus[] = ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada"];
  const availabilityTeamScope = typeof teamScope === "number" ? eq(teams.id, teamScope) : teamScope;
  // The predicate is correlated with current team membership and tenant.
  const incidentTeamScope = availabilityTeamScope === undefined ? undefined
    : exists(db.select({ id: teams.id }).from(teams).where(and(
        eq(teams.id, incidents.assignedTeamId), eq(teams.organizationId, tenantId), availabilityTeamScope)));
  const incidentScope = and(eq(incidentTenantScopes.organizationId, tenantId), inArray(incidents.status, activeStatuses), incidentTeamScope);
  const acceptedScope = and(eq(incidentTenantScopes.organizationId, tenantId), isNotNull(incidents.acceptedAt), incidentTeamScope);
  const availabilityScope = and(eq(teams.active, true), eq(teams.status, "disponivel"), eq(teams.organizationId, tenantId), availabilityTeamScope);
  const scopedIncidents = db.select({ incident: incidents }).from(incidents).innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id));
  const [activeRows, availableRows, acceptedRows, queueRows] = await Promise.all([
    db.select({ total: count() }).from(incidents).innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id)).where(incidentScope),
    db.select({ total: count() }).from(teams).where(availabilityScope),
    db.select({ createdAt: incidents.createdAt, acceptedAt: incidents.acceptedAt }).from(incidents).innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id)).where(acceptedScope).limit(250),
    scopedIncidents.where(incidentScope).orderBy(desc(incidents.createdAt)).limit(24),
  ]);
  const averageResponseSeconds = acceptedRows.length ? Math.round(acceptedRows.reduce((total, row) => total + (row.acceptedAt!.getTime() - row.createdAt.getTime()) / 1000, 0) / acceptedRows.length) : null;
  const weight: Record<IncidentPriority, number> = { critica: 4, alta: 3, media: 2, baixa: 1 };
  return {
    activeIncidents: Number(activeRows[0]?.total ?? 0),
    availableTeams: Number(availableRows[0]?.total ?? 0),
    averageResponseSeconds,
    priorityQueue: queueRows.map(row => row.incident).sort((a, b) => weight[b.priority] - weight[a.priority] || b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 8),
  };
}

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

export async function getOperationalReportForTenant(tenantId: number, input: OperationalReportInput) {
  if (input.startDate && input.endDate && input.startDate > input.endDate) throw new Error("O período inicial não pode ser posterior ao período final.");
  if (input.teamId) await assertTeamTenant(tenantId, input.teamId);
  const db = await requireDb();
  const loadRows = async (range: OperationalReportInput): Promise<OperationalReportRow[]> => {
    const filters = [eq(incidentTenantScopes.organizationId, tenantId)];
    if (range.startDate) filters.push(gte(incidents.createdAt, range.startDate));
    if (range.endDate) filters.push(lte(incidents.createdAt, range.endDate));
    if (range.teamId) filters.push(eq(incidents.assignedTeamId, range.teamId));
    return db.select({ incident: incidents, teamCode: teams.code, teamName: teams.name })
      .from(incidents)
      .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
      .leftJoin(teams, and(eq(incidents.assignedTeamId, teams.id), eq(teams.organizationId, tenantId)))
      .where(and(...filters)).orderBy(desc(incidents.createdAt));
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

/**
 * R019: Saved dashboard filters bound to a team are visible ONLY inside the
 * active tenant that owns that team; foreign-tenant team filters are excluded.
 */
export async function listDashboardSavedFiltersForTenant(tenantId: number, userId: number) {
  const db = await requireDb();
  const rows = await db.select({ filter: dashboardSavedFilters })
    .from(dashboardSavedFilters)
    .leftJoin(teams, and(eq(dashboardSavedFilters.teamId, teams.id), eq(teams.organizationId, tenantId)))
    .where(and(
      eq(dashboardSavedFilters.userId, userId),
      or(isNull(dashboardSavedFilters.teamId), isNotNull(teams.id)),
    ))
    .orderBy(desc(dashboardSavedFilters.isDefault), dashboardSavedFilters.name);
  return rows.map(row => row.filter);
}

/** R019: Prevent deleting a saved filter bound to a team of another tenant. */
export async function deleteDashboardFilterForTenant(tenantId: number, userId: number, filterId: number) {
  const db = await requireDb();
  const visible = (await db.select({ id: dashboardSavedFilters.id })
    .from(dashboardSavedFilters)
    .leftJoin(teams, and(eq(dashboardSavedFilters.teamId, teams.id), eq(teams.organizationId, tenantId)))
    .where(and(
      eq(dashboardSavedFilters.id, filterId),
      eq(dashboardSavedFilters.userId, userId),
      or(isNull(dashboardSavedFilters.teamId), isNotNull(teams.id)),
    ))
    .limit(1))[0];
  if (!visible) throw new TRPCError({ code: "NOT_FOUND", message: "Filtro salvo não encontrado neste tenant." });
  await deleteDashboardFilter({ userId, filterId });
}
