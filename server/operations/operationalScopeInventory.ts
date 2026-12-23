import { eq, gt } from "drizzle-orm";
import { incidents, organizations, teams, vehicles } from "../../drizzle/schema";
import { incidentTenantScopes, vehicleTenantScopes } from "../../drizzle/tenantScopeSchema";
import type { getDb } from "../dbLegacy";

export const OPERATIONAL_SCOPE_REASONS = [
  "consistent", "missing_tenant_scope", "missing_organization",
  "missing_team", "team_without_organization", "team_organization_mismatch",
  "missing_vehicle", "vehicle_without_tenant_scope", "vehicle_organization_mismatch",
] as const;
export type OperationalScopeReason = typeof OPERATIONAL_SCOPE_REASONS[number];

export type OperationalScopeRow = {
  organizationId: number | null;
  matchedOrganization: number | null;
  teamId: number | null;
  matchedTeam: number | null;
  teamOrganization: number | null;
  vehicleId?: number | null;
  matchedVehicle?: number | null;
  vehicleOrganization?: number | null;
};

/** Current structural relationships only; no inference of ownership or repair. */
export function classifyOperationalScope(row: OperationalScopeRow): OperationalScopeReason {
  if (row.organizationId === null) return "missing_tenant_scope";
  if (row.matchedOrganization !== row.organizationId) return "missing_organization";
  if (row.teamId !== null) {
    if (row.matchedTeam !== row.teamId) return "missing_team";
    if (row.teamOrganization === null) return "team_without_organization";
    if (row.teamOrganization !== row.organizationId) return "team_organization_mismatch";
  }
  if (row.vehicleId != null) {
    if (row.matchedVehicle !== row.vehicleId) return "missing_vehicle";
    if (row.vehicleOrganization == null) return "vehicle_without_tenant_scope";
    if (row.vehicleOrganization !== row.organizationId) return "vehicle_organization_mismatch";
  }
  return "consistent";
}

type InventoryDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Counts = Record<OperationalScopeReason, number>;
type PageRow = OperationalScopeRow & { id: number };

async function scan(
  maxRows: number,
  page: (cursor: number, limit: number) => Promise<PageRow[]>,
) {
  const counts = Object.fromEntries(OPERATIONAL_SCOPE_REASONS.map(reason => [reason, 0])) as Counts;
  let scanned = 0;
  let cursor = 0;
  while (true) {
    const limit = Math.min(500, maxRows - scanned + 1);
    const rows = await page(cursor, limit);
    for (const row of rows) {
      if (scanned === maxRows) return { scanned, complete: false, counts };
      counts[classifyOperationalScope(row)]++;
      cursor = row.id;
      scanned++;
    }
    if (rows.length < limit) return { scanned, complete: true, counts };
  }
}

/**
 * One read-only snapshot of both resource domains. No environment lookup,
 * endpoint, individual identifiers or mutation. MaxRows applies per domain.
 * Unassigned teams/vehicles are valid; missing canonical tenant scope is not.
 */
export async function readOperationalScopeInventory(db: InventoryDb, maxRows = 10_000) {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10_000)
    throw new Error("Limite do inventário operacional inválido.");
  return db.transaction(async tx => {
    const incidentReport = await scan(maxRows, async (cursor, limit) =>
      tx.select({
        id: incidents.id,
        organizationId: incidentTenantScopes.organizationId,
        matchedOrganization: organizations.id,
        teamId: incidents.assignedTeamId,
        matchedTeam: teams.id,
        teamOrganization: teams.organizationId,
        vehicleId: incidents.assignedVehicleId,
        matchedVehicle: vehicles.id,
        vehicleOrganization: vehicleTenantScopes.organizationId,
      }).from(incidents)
        .leftJoin(incidentTenantScopes, eq(incidents.id, incidentTenantScopes.incidentId))
        .leftJoin(organizations, eq(incidentTenantScopes.organizationId, organizations.id))
        .leftJoin(teams, eq(incidents.assignedTeamId, teams.id))
        .leftJoin(vehicles, eq(incidents.assignedVehicleId, vehicles.id))
        .leftJoin(vehicleTenantScopes, eq(vehicles.id, vehicleTenantScopes.vehicleId))
        .where(gt(incidents.id, cursor)).orderBy(incidents.id).limit(limit));
    const vehicleReport = await scan(maxRows, async (cursor, limit) =>
      tx.select({
        id: vehicles.id,
        organizationId: vehicleTenantScopes.organizationId,
        matchedOrganization: organizations.id,
        teamId: vehicles.teamId,
        matchedTeam: teams.id,
        teamOrganization: teams.organizationId,
      }).from(vehicles)
        .leftJoin(vehicleTenantScopes, eq(vehicles.id, vehicleTenantScopes.vehicleId))
        .leftJoin(organizations, eq(vehicleTenantScopes.organizationId, organizations.id))
        .leftJoin(teams, eq(vehicles.teamId, teams.id))
        .where(gt(vehicles.id, cursor)).orderBy(vehicles.id).limit(limit));
    return { incidents: incidentReport, vehicles: vehicleReport,
      complete: incidentReport.complete && vehicleReport.complete };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
