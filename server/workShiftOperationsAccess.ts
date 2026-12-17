import { TRPCError } from "@trpc/server";
import { getPermissionScope, resolveAuthorizedTeamFilter, assertPermission, assertTeamScope } from "./accessControl";
import { isCanonicalGlobalScope } from "./accessPolicies";

export const WORK_SHIFT_OPERATIONS_PERMISSIONS = {
  view: "work_shift_operations.view",
  manage: "work_shift_operations.manage",
} as const;

type WorkShiftOperationsUser = Parameters<typeof assertPermission>[0];
type AuthorizedOperationsScope = { tenantId: number; teamId?: number };

async function resolveTenantFromAssignments(
  user: WorkShiftOperationsUser,
  permission: string,
  teamId?: number,
  activeTenantId?: number,
): Promise<AuthorizedOperationsScope> {
  const authorizedTeamId = await resolveAuthorizedTeamFilter(user, teamId, permission);
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  const organizationIds = Array.from(new Set(grants.map(item => item.organizationId).filter((value): value is number => value !== null)));

  if (activeTenantId) {
    if (authorizedTeamId !== undefined) {
      await assertTeamScope(user, authorizedTeamId, permission, activeTenantId);
    } else if (usesDynamicRoles && !grants.some(isCanonicalGlobalScope)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Selecione uma equipe autorizada para operação de jornada." });
    }
    return { tenantId: activeTenantId, teamId: authorizedTeamId };
  }

  if (organizationIds.length === 1) return { tenantId: organizationIds[0], teamId: authorizedTeamId };
  throw new TRPCError({ code: "BAD_REQUEST", message: "Selecione um escopo que determine uma única organização para a operação de jornada." });
}

export async function resolveWorkShiftOperationsViewScope(user: WorkShiftOperationsUser, teamId?: number, activeTenantId?: number) {
  return resolveTenantFromAssignments(user, WORK_SHIFT_OPERATIONS_PERMISSIONS.view, teamId, activeTenantId);
}

export async function resolveWorkShiftOperationsManageScope(user: WorkShiftOperationsUser, teamId?: number, activeTenantId?: number) {
  return resolveTenantFromAssignments(user, WORK_SHIFT_OPERATIONS_PERMISSIONS.manage, teamId, activeTenantId);
}

/** A policy is tenant-wide; a team/unit grant cannot administer it. */
export async function resolveWorkShiftOperationsSlaScope(user: WorkShiftOperationsUser, permission: string, tenantId: number, teamId?: number) {
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new TRPCError({ code: "FORBIDDEN", message: "Empresa ativa inválida." });
  if (usesDynamicRoles && !grants.some(grant => isCanonicalGlobalScope(grant) ||
      (grant.defaultScope === "organizacao" && grant.organizationId === tenantId &&
        grant.organizationalUnitId === null && grant.teamId === null))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Política SLA exige autorização no escopo de toda a empresa." });
  }
  if (teamId !== undefined) await assertTeamScope(user, teamId, permission, tenantId);
  return { tenantId };
}

export async function assertWorkShiftOperationsView(user: WorkShiftOperationsUser, teamId?: number, activeTenantId?: number) {
  await assertPermission(user, WORK_SHIFT_OPERATIONS_PERMISSIONS.view);
  if (teamId !== undefined) await assertTeamScope(user, teamId, WORK_SHIFT_OPERATIONS_PERMISSIONS.view, activeTenantId);
}

export async function assertWorkShiftOperationsManage(user: WorkShiftOperationsUser, teamId?: number, activeTenantId?: number) {
  await assertPermission(user, WORK_SHIFT_OPERATIONS_PERMISSIONS.manage);
  if (teamId !== undefined) await assertTeamScope(user, teamId, WORK_SHIFT_OPERATIONS_PERMISSIONS.manage, activeTenantId);
}

export function assertWorkShiftOperationsTenant(expectedTenantId: number, actualTenantId: number) {
  if (expectedTenantId !== actualTenantId) throw new TRPCError({ code: "FORBIDDEN", message: "Operação fora do tenant autorizado." });
}
