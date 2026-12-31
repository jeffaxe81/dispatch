import { evaluateFormPermission, FORM_PERMISSIONS, type FormPermission } from "./forms/formAccess";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { accessPermissions, accessRoles, rolePermissions, teams, userRoleAssignments, type User } from "../drizzle/schema";
import type { OperationalRole } from "../shared/operations";
import { getDb } from "./db";
import { recordDeniedPermission } from "./deniedPermissionAudit";
import { ENV } from "./_core/env";
import { managedProfileUnavailable, requiresManagedProfile } from "./managedProfilePolicy";
import { filterCanonicalGlobalPermissions, isCanonicalGlobalScope, isRoleScopeAssignmentValid } from "./accessPolicies";
import { filterRolePermissionCodes, homologationRuntimeEnabled, isReservedHomologationCode, mustUseDynamicAuthorization, isHomologationRouteAllowed } from "../shared/homologationProfiles";

export type PermissionCode = string;
type CurrentUser = Pick<User, "id" | "openId" | "role" | "operationalRole" | "teamId" | "active">;

const legacyPermissions: Record<OperationalRole, Set<PermissionCode>> = {
  administrador: new Set(["*"]),
  supervisor: new Set(["occurrences.view", "occurrences.assign", "occurrences.change_priority", "occurrences.close", "dispatch.view", "dispatch.reassign", "agents.view", "agents.track", "teams.view", "vehicles.view", "reports.view"]),
  despachador: new Set(["occurrences.view", "occurrences.assign", "occurrences.change_priority", "dispatch.view", "dispatch.create", "dispatch.reassign", "dispatch.cancel", "agents.view", "agents.track", "teams.view", "vehicles.view", "reports.view", "reports.export"]),
  operador: new Set(["occurrences.view", "occurrences.create", "occurrences.edit", "dispatch.view"]),
  agente: new Set(["occurrences.view", "occurrences.transition", "occurrences.close", "dispatch.view", "teams.view", "vehicles.view"]),
};

export type AccessAssignment = {
  roleCode: string;
  defaultScope: "global" | "organizacao" | "unidade" | "departamento" | "grupo" | "equipe";
  organizationId: number | null;
  organizationalUnitId: number | null;
  teamId: number | null;
};

export function hasBaseSuperAdministratorAccess(user: Pick<CurrentUser, "active" | "role" | "openId">, ownerOpenId: string): boolean {
  return user.active && (user.role === "admin" || (ownerOpenId !== "" && user.openId === ownerOpenId));
}

export function hasSuperAdministratorAssignment(assignments: AccessAssignment[]) {
  return assignments.some(assignment => assignment.roleCode === "super_administrador" && isCanonicalGlobalScope(assignment));
}

export function hasAdministratorAssignment(assignments: AccessAssignment[]) {
  return assignments.some(assignment => assignment.roleCode === "administrador" &&
    isRoleScopeAssignmentValid(assignment));
}

export function hasAdministratorAssignmentForOrganization(assignments: AccessAssignment[], organizationId: number) {
  if (!Number.isSafeInteger(organizationId) || organizationId <= 0) return false;
  return assignments.some(assignment => {
    if (assignment.roleCode !== "administrador" || !isRoleScopeAssignmentValid(assignment)) return false;
    if (assignment.defaultScope === "global") return isCanonicalGlobalScope(assignment);
    return assignment.organizationId === organizationId;
  });
}

export function evaluatePermission(input: { active: boolean; operationalRole: OperationalRole; hasDynamicAssignments: boolean; dynamicPermissions: Iterable<PermissionCode> }, permission: PermissionCode) {
  if (!input.active) return false;
  const dynamicPermissions = new Set(input.dynamicPermissions);
  if (input.hasDynamicAssignments) return dynamicPermissions.has(permission);
  const legacy = legacyPermissions[input.operationalRole];
  return legacy?.has("*") || legacy?.has(permission) || false;
}

export function resolveEffectivePermissions(input: { active: boolean; operationalRole: OperationalRole; hasDynamicAssignments: boolean; dynamicPermissions: Iterable<PermissionCode> }, catalog: Iterable<PermissionCode>) {
  if (!input.active) return [];
  const catalogCodes = Array.from(catalog);
  if (catalogCodes.length > 0) {
    const dynamicPermissions = new Set(input.dynamicPermissions);
    return catalogCodes.filter(code => evaluatePermission({ ...input, dynamicPermissions }, code));
  }
  if (input.hasDynamicAssignments) return Array.from(new Set(input.dynamicPermissions));
  return Array.from(legacyPermissions[input.operationalRole] ?? []);
}

export type AccessPermissionGrant = AccessAssignment & { code: PermissionCode };

/** Keep the permission and scope from the very same active assignment. */
export function selectPermissionGrants<T extends AccessPermissionGrant>(rows: T[], permission: PermissionCode, stage: unknown, enabled: unknown) {
  return rows.filter(row => row.code === permission && isRoleScopeAssignmentValid(row) &&
    (homologationRuntimeEnabled(stage, enabled) || !isReservedHomologationCode(row.roleCode)));
}

export function evaluateTeamScope(assignments: AccessAssignment[], team: { organizationId: number | null; organizationalUnitId: number | null; id: number }, activeOrganizationId?: number | null) {
  if (activeOrganizationId !== undefined && activeOrganizationId !== null && team.organizationId !== activeOrganizationId) return false;
  return assignments.some(assignment => {
    if (assignment.defaultScope === "global") return isCanonicalGlobalScope(assignment);
    if (!isRoleScopeAssignmentValid(assignment)) return false;
    if (assignment.organizationId !== null && assignment.organizationId !== team.organizationId) return false;
    // Optional narrower identifiers constrain an organization/unit grant too.
    if (assignment.organizationalUnitId !== null && assignment.organizationalUnitId !== team.organizationalUnitId) return false;
    if (assignment.teamId !== null && assignment.teamId !== team.id) return false;
    if (assignment.teamId === team.id) return true;
    if (assignment.defaultScope === "organizacao") return assignment.organizationId !== null && assignment.organizationId === team.organizationId;
    if (["unidade", "departamento", "grupo"].includes(assignment.defaultScope)) {
      return assignment.organizationId === team.organizationId && assignment.organizationalUnitId !== null && assignment.organizationalUnitId === team.organizationalUnitId;
    }
    return false;
  });
}

export function requiresExplicitTeamSelection(assignments: AccessAssignment[]) {
  return assignments.length > 0 && !assignments.some(isCanonicalGlobalScope);
}

export async function getAccessSnapshot(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const validAssignment = and(
    eq(userRoleAssignments.userId, userId),
    eq(userRoleAssignments.active, true),
    eq(accessRoles.active, true),
    or(isNull(userRoleAssignments.expiresAt), gt(userRoleAssignments.expiresAt, new Date())),
  );
  const [assignments, permissions, historyRoles] = await Promise.all([
    db.select({
      roleCode: accessRoles.code,
      defaultScope: accessRoles.defaultScope,
      organizationId: userRoleAssignments.organizationId,
      organizationalUnitId: userRoleAssignments.organizationalUnitId,
      teamId: userRoleAssignments.teamId,
    }).from(userRoleAssignments).innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id)).where(validAssignment),
    db.select({
      code: accessPermissions.code,
      roleCode: accessRoles.code,
      defaultScope: accessRoles.defaultScope,
      organizationId: userRoleAssignments.organizationId,
      organizationalUnitId: userRoleAssignments.organizationalUnitId,
      teamId: userRoleAssignments.teamId,
    }).from(userRoleAssignments)
      .innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, accessRoles.id))
      .innerJoin(accessPermissions, eq(rolePermissions.permissionId, accessPermissions.id))
      .where(and(validAssignment, eq(accessPermissions.active, true))),
    db.select({ roleCode: accessRoles.code }).from(userRoleAssignments)
      .innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
      .where(eq(userRoleAssignments.userId, userId)),
  ]);
  // Keep an inactive-stage QA assignment in the snapshot: stripping the role
  // itself could restore broad permissions from the user's legacy role.
  const hasHistoricQaRole = historyRoles.some(row => isReservedHomologationCode(row.roleCode));
  return { assignments: assignments as AccessAssignment[], hasHistoricQaRole,
    hasAssignmentHistory: historyRoles.length > 0,
    // Do not reconstruct scope from the flattened set of permission codes.
    permissionGrants: permissions as AccessPermissionGrant[],
    permissions: new Set(filterRolePermissionCodes(filterCanonicalGlobalPermissions(permissions).filter(isRoleScopeAssignmentValid),
      process.env.AXE_DEPLOYMENT_STAGE, process.env.AXE_HOMOLOGATION_ENABLED)) };
}

type PermissionTransaction=Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0];
type ExpiringGrant=AccessPermissionGrant & {expiresAt:Date|null};
export type LockedMutationPermissionScope={usesDynamicRoles:boolean;grants:ExpiringGrant[]};

function isCurrentGrant(row:{expiresAt:Date|null},now:number):boolean {
  return Number.isFinite(now)&&(row.expiresAt===null ||
    (row.expiresAt instanceof Date&&Number.isFinite(row.expiresAt.getTime())&&row.expiresAt.getTime()>now));
}

/** Current super-admin status, independent of a stale router snapshot.
 * Keep role/assignment locks until commit and recheck expiry after waiting.
 * Mirrors assertSuperAdministrator; no fallback for expired dynamic roles. */
export async function lockSuperAdministrator(tx:PermissionTransaction,user:CurrentUser){
  const grants=await tx.select({roleCode:accessRoles.code,defaultScope:accessRoles.defaultScope,
    organizationId:userRoleAssignments.organizationId,organizationalUnitId:userRoleAssignments.organizationalUnitId,
    teamId:userRoleAssignments.teamId,active:userRoleAssignments.active,roleActive:accessRoles.active,
    expiresAt:userRoleAssignments.expiresAt}).from(userRoleAssignments)
    .innerJoin(accessRoles,eq(userRoleAssignments.roleId,accessRoles.id))
    .where(eq(userRoleAssignments.userId,user.id)).for("share");
  const check=(now=Date.now())=>{
    if(!user.active||(!hasBaseSuperAdministratorAccess(user,ENV.ownerOpenId)&&
      !hasSuperAdministratorAssignment(grants.filter(g=>g.active&&g.roleActive&&isCurrentGrant(g,now)))))
      throw new TRPCError({code:"FORBIDDEN",message:"Autorização Super Administrador revogada ou expirada."});
  };
  check();
  return check;
}

/** Call only after locking the authenticated user and session in this same
 * transaction. Locking reads see current rows (not a stale repeatable-read
 * snapshot). Shared locks prevent role/grant changes during the mutation
 * without serializing unrelated users that hold the same role.
 */
export async function getLockedMutationPermission(
  tx:PermissionTransaction,user:CurrentUser,permission:PermissionCode,homologationRoute?:string,
):Promise<LockedMutationPermissionScope>{
  const history=await tx.select({roleCode:accessRoles.code,roleActive:accessRoles.active,
    active:userRoleAssignments.active,expiresAt:userRoleAssignments.expiresAt,
    defaultScope:accessRoles.defaultScope,organizationId:userRoleAssignments.organizationId,teamId:userRoleAssignments.teamId})
    .from(userRoleAssignments).innerJoin(accessRoles,eq(userRoleAssignments.roleId,accessRoles.id))
    .where(eq(userRoleAssignments.userId,user.id)).for("share");
  const rows=await tx.select({code:accessPermissions.code,roleCode:accessRoles.code,
    defaultScope:accessRoles.defaultScope,organizationId:userRoleAssignments.organizationId,
    organizationalUnitId:userRoleAssignments.organizationalUnitId,teamId:userRoleAssignments.teamId,
    expiresAt:userRoleAssignments.expiresAt})
    .from(userRoleAssignments).innerJoin(accessRoles,eq(userRoleAssignments.roleId,accessRoles.id))
    .innerJoin(rolePermissions,eq(rolePermissions.roleId,accessRoles.id))
    .innerJoin(accessPermissions,eq(rolePermissions.permissionId,accessPermissions.id))
    .where(and(eq(userRoleAssignments.userId,user.id),eq(userRoleAssignments.active,true),
      eq(accessRoles.active,true),eq(accessPermissions.active,true),eq(accessPermissions.code,permission))).for("share");
  const now=Date.now();
  const activeHistory=history.filter(row=>row.active&&row.roleActive&&isCurrentGrant(row,now));
  const activeCount=activeHistory.length;
  const usesDynamicRoles=mustUseDynamicAuthorization(activeCount,history.some(row=>isReservedHomologationCode(row.roleCode)))||
    requiresManagedProfile({role:user.role,openId:user.openId,ownerOpenId:ENV.ownerOpenId,hasAssignmentHistory:history.length>0});
  const grants=selectPermissionGrants(rows.filter(row=>isCurrentGrant(row,now)),permission,
    process.env.AXE_DEPLOYMENT_STAGE,process.env.AXE_HOMOLOGATION_ENABLED);
  const permissionInput={active:user.active,operationalRole:user.operationalRole,hasDynamicAssignments:usesDynamicRoles,dynamicPermissions:grants.map(grant=>grant.code)};
  const allowed=(FORM_PERMISSIONS as readonly string[]).includes(permission) ? evaluateFormPermission(permissionInput,permission as FormPermission) : evaluatePermission(permissionInput,permission);
  if(!allowed ||
     (usesDynamicRoles&&grants.length===0))
    throw new TRPCError({code:"FORBIDDEN",message:"Permissão operacional revogada, expirada ou sem escopo válido."});
  // Optional QA route fence must be evaluated against the same locking read,
  // not an earlier snapshot taken by the HTTP router.
  if(homologationRoute!==undefined&&history.some(row=>isReservedHomologationCode(row.roleCode))){
    const qa=activeHistory.filter(row=>isReservedHomologationCode(row.roleCode));
    if((qa.length===0&&activeCount===0)||(qa.length>0&&(
        qa.length!==1||activeCount!==1||!qa[0].organizationId||
        (qa[0].defaultScope==="equipe"&&!qa[0].teamId)||
        !isHomologationRouteAllowed(qa[0].roleCode,homologationRoute,grants.map(grant=>grant.code)))))
      throw new TRPCError({code:"FORBIDDEN",message:"Rota de homologação revogada ou sem escopo válido."});
  }
  // No external audit connection while the user row is locked.
  return {usesDynamicRoles,grants};
}

/** Recheck expiration after waiting for target locks. A teamless incident
 * only admits a canonical global grant or an unrestricted matching org grant;
 * a narrower unit/team grant must not silently expand to the entire tenant.
 */
export function assertLockedMutationTarget(
  scope:LockedMutationPermissionScope,
  team:{id:number;organizationId:number|null;organizationalUnitId:number|null}|undefined,
  activeOrganizationId?:number,now=Date.now(),
):void{
  if(team&&activeOrganizationId!==undefined&&team.organizationId!==activeOrganizationId)
    throw new TRPCError({code:"FORBIDDEN",message:"Equipe fora da empresa autorizada."});
  if(!scope.usesDynamicRoles)return;
  const grants=scope.grants.filter(grant=>isCurrentGrant(grant,now));
  const allowed=team?evaluateTeamScope(grants,team,activeOrganizationId):
    grants.some(grant=>isCanonicalGlobalScope(grant) ||
      (grant.defaultScope==="organizacao"&&activeOrganizationId!==undefined&&
        grant.organizationId===activeOrganizationId&&grant.organizationalUnitId===null&&grant.teamId===null));
  if(!allowed)throw new TRPCError({code:"FORBIDDEN",message:"Escopo operacional revogado, expirado ou incompatível com o destino."});
}

/** A new team can be created only in an authorized organization/unit.
 * A grant constrained to an existing team cannot authorize creating another. */
export function assertLockedTeamCreationTarget(
  scope: LockedMutationPermissionScope, organizationId: number | null, unitId: number | null, now = Date.now(),
): void {
  if (!scope.usesDynamicRoles) return;
  const allowed = scope.grants.some(grant => {
    if (!isCurrentGrant(grant, now) || !isRoleScopeAssignmentValid(grant)) return false;
    if (isCanonicalGlobalScope(grant)) return true;
    if (organizationId === null || grant.organizationId !== organizationId || grant.teamId !== null) return false;
    if (grant.organizationalUnitId !== null && grant.organizationalUnitId !== unitId) return false;
    return grant.defaultScope === "organizacao" ||
      (["unidade", "departamento", "grupo"].includes(grant.defaultScope) && grant.organizationalUnitId !== null);
  });
  if (!allowed)
    throw new TRPCError({ code: "FORBIDDEN", message: "Escopo operacional incompatível com a criação da equipe." });
}

export async function hasPermission(user: CurrentUser, permission: PermissionCode) {
  const snapshot = await getAccessSnapshot(user.id);
  return evaluatePermission({ active: user.active, operationalRole: user.operationalRole, hasDynamicAssignments: mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole) || requiresManagedProfile({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: snapshot.hasAssignmentHistory }), dynamicPermissions: snapshot.permissions }, permission);
}

export async function getEffectiveAccess(user: CurrentUser) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [snapshot, catalog] = await Promise.all([getAccessSnapshot(user.id), db.select({ code: accessPermissions.code }).from(accessPermissions).where(eq(accessPermissions.active, true))]);
  // A QA account with expired/revoked role history must not show legacy grants
  // in the access.me response when all dynamic assignments have expired.
  const input = { active: user.active, operationalRole: user.operationalRole,
    hasDynamicAssignments: mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole) || requiresManagedProfile({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: snapshot.hasAssignmentHistory }),
    dynamicPermissions: snapshot.permissions };
  const permissions = resolveEffectivePermissions(input, catalog.map(row => row.code));
  return { permissions, assignments: snapshot.assignments, usesDynamicRoles: mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole) || requiresManagedProfile({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: snapshot.hasAssignmentHistory }), isSuperAdministrator: user.active && (hasBaseSuperAdministratorAccess(user, ENV.ownerOpenId) || hasSuperAdministratorAssignment(snapshot.assignments)) };
}

export async function assertPermission(user: CurrentUser, permission: PermissionCode) {
  if (!user.active) {
    await recordDeniedPermission(user.id, "account.inactive");
    throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  }
  if (!(await hasPermission(user, permission))) {
    await recordDeniedPermission(user.id, permission);
    throw new TRPCError({ code: "FORBIDDEN", message: "Permissão insuficiente para esta operação." });
  }
}

/** Resolve a single permission and its actual grants from one snapshot. */
export async function getPermissionScope(user: CurrentUser, permission: PermissionCode) {
  const snapshot = await getAccessSnapshot(user.id);
  const usesDynamicRoles = mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole) ||
    requiresManagedProfile({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId, hasAssignmentHistory: snapshot.hasAssignmentHistory });
  if (!evaluatePermission({ active: user.active, operationalRole: user.operationalRole,
      hasDynamicAssignments: usesDynamicRoles, dynamicPermissions: snapshot.permissions }, permission)) {
    await recordDeniedPermission(user.id, permission);
    throw new TRPCError({ code: "FORBIDDEN", message: "Permissão insuficiente para esta operação." });
  }
  const grants = selectPermissionGrants(snapshot.permissionGrants, permission,
    process.env.AXE_DEPLOYMENT_STAGE, process.env.AXE_HOMOLOGATION_ENABLED);
  if (usesDynamicRoles && grants.length === 0)
    throw new TRPCError({ code: "FORBIDDEN", message: "Permissão sem vínculo de escopo válido." });
  return { usesDynamicRoles, grants };
}

/** Global catalog rows have no tenant ownership; a scoped grant must not
 * become a global read just because its permission code matches. */
export async function assertGlobalPermission(user: CurrentUser, permission: PermissionCode) {
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  if (usesDynamicRoles && !grants.some(isCanonicalGlobalScope))
    throw new TRPCError({ code: "FORBIDDEN", message: "A consulta exige permissão de escopo global." });
}

/** A team/unit grant cannot authorize reading an organization-wide workflow. */
export async function assertOrganizationPermission(user: CurrentUser, permission: PermissionCode, organizationId: number) {
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  if (usesDynamicRoles && !grants.some(grant => isCanonicalGlobalScope(grant) ||
    (grant.defaultScope === "organizacao" && grant.organizationId === organizationId &&
      grant.organizationalUnitId === null && grant.teamId === null)))
    throw new TRPCError({ code: "FORBIDDEN", message: "Permissão sem escopo integral da organização." });
}

export async function assertTeamScope(user: CurrentUser, teamId: number, permission: PermissionCode, activeOrganizationId?: number | null) {
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  if (!usesDynamicRoles && activeOrganizationId === undefined) {
    if (user.operationalRole === "agente" && user.teamId !== teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Ação permitida apenas no escopo da equipe vinculada." });
    return;
  }
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const team = (await db.select({ id: teams.id, organizationId: teams.organizationId, organizationalUnitId: teams.organizationalUnitId }).from(teams).where(eq(teams.id, teamId)).limit(1))[0];
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Equipe não encontrada." });
  if (activeOrganizationId !== undefined && activeOrganizationId !== null && team.organizationId !== activeOrganizationId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "A equipe selecionada pertence a outra organização/tenant." });
  }
  if (!usesDynamicRoles) {
    if (user.operationalRole === "agente" && user.teamId !== teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Ação permitida apenas no escopo da equipe vinculada." });
    return;
  }
  if (evaluateTeamScope(grants, team, activeOrganizationId)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: "O papel não possui escopo para a equipe selecionada." });
}

/**
 * Convert an optional team filter into a safe filter for reports/exports.
 * Dynamically scoped users must select one authorized team; otherwise an
 * omitted filter would silently widen the query to every organization.
 */
export async function resolveAuthorizedTeamFilter(user: CurrentUser, requestedTeamId: number | undefined, permission: PermissionCode, activeOrganizationId?: number | null) {
  await assertPermission(user, permission);
  if (user.operationalRole === "agente") {
    if (!user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Agente sem equipe vinculada." });
    await assertTeamScope(user, user.teamId, permission, activeOrganizationId);
    return user.teamId;
  }
  if (requestedTeamId !== undefined) {
    await assertTeamScope(user, requestedTeamId, permission, activeOrganizationId);
    return requestedTeamId;
  }
  const { usesDynamicRoles, grants } = await getPermissionScope(user, permission);
  if (usesDynamicRoles && requiresExplicitTeamSelection(grants)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Selecione uma equipe dentro do seu escopo para consultar ou exportar o relatório." });
  }
  return undefined;
}

export async function assertAdminAccess(user: CurrentUser) {
  const canManageUsers = await hasPermission(user, "users.edit");
  const canManageRoles = await hasPermission(user, "roles.edit");
  if (!canManageUsers && !canManageRoles) throw new TRPCError({ code: "FORBIDDEN", message: "Acesso administrativo não autorizado." });
}

export async function assertSuperAdministrator(user: CurrentUser) {
  if (!user.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  if (hasBaseSuperAdministratorAccess(user, ENV.ownerOpenId)) return;
  const snapshot = await getAccessSnapshot(user.id);
  if (hasSuperAdministratorAssignment(snapshot.assignments)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: "Configurações gerais disponíveis somente para o perfil Super Administrador." });
}

/** The ALRT catalog entry is global, not scoped to a tenant. Keep the
 * existing legacy administrator path only when no managed grants apply. */
function canApproveGlobalIntegration(user: CurrentUser, assignments: AccessAssignment[], hasAssignmentHistory: boolean, hasHistoricQaRole: boolean) {
  if (!user.active || hasHistoricQaRole ||
      managedProfileUnavailable({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId,
        hasAssignmentHistory, validAssignmentCount: assignments.length })) return false;
  const globals = assignments.filter(isCanonicalGlobalScope);
  if (assignments.length === 0) return user.operationalRole === "administrador";
  return globals.some(a => a.roleCode === "administrador") ||
    (user.operationalRole === "administrador" && globals.length > 0);
}

export async function lockGlobalIntegrationApproval(tx: PermissionTransaction, user: CurrentUser) {
  const grants = await tx.select({ roleCode: accessRoles.code, defaultScope: accessRoles.defaultScope,
    organizationId: userRoleAssignments.organizationId, organizationalUnitId: userRoleAssignments.organizationalUnitId,
    teamId: userRoleAssignments.teamId, active: userRoleAssignments.active, roleActive: accessRoles.active,
    expiresAt: userRoleAssignments.expiresAt }).from(userRoleAssignments)
    .innerJoin(accessRoles, eq(userRoleAssignments.roleId, accessRoles.id))
    .where(eq(userRoleAssignments.userId, user.id)).for("share");
  const check = () => {
    const now = Date.now();
    if (!canApproveGlobalIntegration(user, grants.filter(g => g.active && g.roleActive && isCurrentGrant(g, now)),
        grants.length > 0, grants.some(g => isReservedHomologationCode(g.roleCode))))
      throw new TRPCError({ code: "FORBIDDEN", message: "A pré-aprovação ALRT exige Administrador de escopo global." });
  };
  check();
  return check;
}

export async function assertIntegrationApprovalAdministrator(user: CurrentUser, organizationId?: number) {
  if (!user.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  const snapshot = await getAccessSnapshot(user.id);
  if (managedProfileUnavailable({ role: user.role, openId: user.openId, ownerOpenId: ENV.ownerOpenId,
    hasAssignmentHistory: snapshot.hasAssignmentHistory, validAssignmentCount: snapshot.assignments.length })) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Conta sem perfil operacional válido." });
  }

  if (organizationId !== undefined) {
    if (hasAdministratorAssignmentForOrganization(snapshot.assignments, organizationId)) return;
    if (snapshot.assignments.length === 0 && user.operationalRole === "administrador") return;
    throw new TRPCError({ code: "FORBIDDEN", message: "O Administrador não possui escopo para a organização da integração." });
  }

  if (canApproveGlobalIntegration(user, snapshot.assignments, snapshot.hasAssignmentHistory, snapshot.hasHistoricQaRole)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: "A pré-aprovação de integrações produtivas é permitida somente ao perfil Administrador." });
}
