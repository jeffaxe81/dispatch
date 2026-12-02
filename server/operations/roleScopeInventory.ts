import { eq, gt } from "drizzle-orm";
import { accessRoles, organizations, organizationalUnits, teams, userRoleAssignments } from "../../drizzle/schema";
import type { getDb } from "../dbLegacy";
import { isRoleScopeAssignmentValid, type RoleScopeAssignment } from "../accessPolicies";

export const SCOPE_INVENTORY_REASONS = [
  "consistent", "missing_role", "invalid_scope", "missing_organization",
  "missing_unit", "unit_organization_mismatch", "missing_team",
  "team_organization_mismatch", "team_unit_mismatch",
] as const;
export type ScopeInventoryReason = typeof SCOPE_INVENTORY_REASONS[number];

export type ScopeInventoryRow = {
  defaultScope: RoleScopeAssignment["defaultScope"] | null;
  organizationId: number | null;
  organizationalUnitId: number | null;
  teamId: number | null;
  organizationExists: boolean;
  unit: { organizationId: number } | null;
  team: { organizationId: number | null; organizationalUnitId: number | null } | null;
};

/** Structural classification only. No authorization, expiry or active-state decision. */
export function classifyRoleScope(row: ScopeInventoryRow): ScopeInventoryReason {
  if (row.defaultScope === null) return "missing_role";
  if (!isRoleScopeAssignmentValid({ ...row, defaultScope: row.defaultScope })) return "invalid_scope";
  if (row.organizationId !== null && !row.organizationExists) return "missing_organization";
  if (row.organizationalUnitId !== null) {
    if (!row.unit) return "missing_unit";
    if (row.organizationId !== null && row.unit.organizationId !== row.organizationId)
      return "unit_organization_mismatch";
  }
  if (row.teamId !== null) {
    if (!row.team) return "missing_team";
    if ((row.organizationId !== null && row.team.organizationId !== row.organizationId) ||
        (row.unit && row.team.organizationId !== row.unit.organizationId))
      return "team_organization_mismatch";
    if (row.organizationalUnitId !== null && row.team.organizationalUnitId !== row.organizationalUnitId)
      return "team_unit_mismatch";
  }
  return "consistent";
}

type InventoryDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Counts = Record<ScopeInventoryReason, number>;
function emptyCounts(): Counts {
  return Object.fromEntries(SCOPE_INVENTORY_REASONS.map(reason => [reason, 0])) as Counts;
}

/**
 * Explicit database dependency; no environment lookup, endpoint, mutation or
 * automatic repair. A bounded read-only snapshot returns aggregate counts only.
 * A truncated result is never evidence that the remaining rows are consistent.
 */
export async function readRoleScopeInventory(db: InventoryDb, maxRows = 10_000) {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10_000)
    throw new Error("Limite do inventário de vínculos inválido.");
  return db.transaction(async tx => {
    let cursor = 0;
    let scanned = 0;
    let complete = false;
    const active = emptyCounts();
    const inactive = emptyCounts();
    // Read one extra row to distinguish an exact-limit result from truncation.
    while (scanned <= maxRows) {
      const limit = Math.min(500, maxRows - scanned + 1);
      const rows = await tx.select({
        id: userRoleAssignments.id,
        active: userRoleAssignments.active,
        defaultScope: accessRoles.defaultScope,
        organizationId: userRoleAssignments.organizationId,
        organizationalUnitId: userRoleAssignments.organizationalUnitId,
        teamId: userRoleAssignments.teamId,
        matchedOrganization: organizations.id,
        matchedUnit: organizationalUnits.id,
        unitOrganization: organizationalUnits.organizationId,
        matchedTeam: teams.id,
        teamOrganization: teams.organizationId,
        teamUnit: teams.organizationalUnitId,
      }).from(userRoleAssignments)
        .leftJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
        .leftJoin(organizations, eq(userRoleAssignments.organizationId, organizations.id))
        .leftJoin(organizationalUnits, eq(userRoleAssignments.organizationalUnitId, organizationalUnits.id))
        .leftJoin(teams, eq(userRoleAssignments.teamId, teams.id))
        .where(gt(userRoleAssignments.id, cursor))
        .orderBy(userRoleAssignments.id).limit(limit);
      for (const row of rows) {
        if (scanned === maxRows) return { scanned, complete: false, active, inactive };
        const reason = classifyRoleScope({
          defaultScope: row.defaultScope,
          organizationId: row.organizationId,
          organizationalUnitId: row.organizationalUnitId,
          teamId: row.teamId,
          organizationExists: row.matchedOrganization !== null,
          unit: row.matchedUnit !== null && row.unitOrganization !== null
            ? { organizationId: row.unitOrganization } : null,
          team: row.matchedTeam !== null
            ? { organizationId: row.teamOrganization, organizationalUnitId: row.teamUnit } : null,
        });
        (row.active ? active : inactive)[reason]++;
        cursor = row.id;
        scanned++;
      }
      if (rows.length < limit) {
        complete = true;
        break;
      }
    }
    return { scanned, complete, active, inactive };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
