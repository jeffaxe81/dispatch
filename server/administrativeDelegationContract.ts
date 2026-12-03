import { isRoleScopeAssignmentValid, type RoleScopeAssignment } from "./accessPolicies";

/** Candidate contract, not connected to runtime authorization. */
export type DelegationScope = RoleScopeAssignment & {
  roleCode: string;
  // Must be established from authoritative rows by a future integration.
  relationshipsVerified: boolean;
  permissionCodes: readonly string[];
};

export type DelegationContext = {
  actor: {
    id: number;
    active: boolean;
    isSuperAdministrator: boolean;
    permissions: readonly string[];
    scopes: readonly DelegationScope[];
  };
  target: {
    id: number;
    active: boolean;
    isProtectedAdministrator: boolean;
    currentScopes: readonly DelegationScope[];
  };
  operation: "assign" | "reactivate" | "deactivate";
  requested: DelegationScope;
};

export const DELEGATION_OPERATIONAL_PERMISSIONS = [
  "occurrences.view", "occurrences.create", "occurrences.edit",
  "occurrences.assign", "occurrences.change_priority", "occurrences.close",
  "occurrences.transition", "dispatch.view", "dispatch.create",
  "dispatch.reassign", "dispatch.cancel", "agents.view", "agents.track",
  "teams.view", "vehicles.view", "reports.view",
] as const;
const operationalPermissions = new Set<string>(DELEGATION_OPERATIONAL_PERMISSIONS);

export type DelegationDecision =
  | "allow_global_review"
  | "allow_organization_review"
  | "deny_actor"
  | "deny_target"
  | "deny_scope"
  | "deny_permission";

function isPositiveId(id: number | null | undefined): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

function verifiedScope(scope: DelegationScope): boolean {
  return scope.relationshipsVerified === true && isRoleScopeAssignmentValid(scope);
}

function safeOperationalScope(scope: DelegationScope, organizationId: number, actorPermissions: Set<string>): boolean {
  return verifiedScope(scope) && scope.defaultScope !== "global" &&
    scope.organizationId === organizationId &&
    scope.roleCode !== "administrador" && scope.roleCode !== "super_administrador" &&
    !scope.roleCode.startsWith("homolog_") &&
    scope.permissionCodes.every(code => operationalPermissions.has(code) && actorPermissions.has(code));
}

/**
 * Proposed organizational delegation for existing accounts only.
 * This is a pure decision over a verified snapshot, not an authorization
 * guard. All allow decisions require the future transaction/session checks.
 */
export function evaluateDelegationContract(input: DelegationContext): DelegationDecision {
  const { actor, target, requested } = input;
  const permissions = new Set(actor.permissions);
  if (!actor.active || !isPositiveId(actor.id) || !permissions.has("roles.assign")) return "deny_actor";
  if (!isPositiveId(target.id) || actor.id === target.id || !target.active) return "deny_target";
  if (!verifiedScope(requested)) return "deny_scope";

  // Global administration remains subject to the existing independent role,
  // session and special-profile constraints. This result is not a write permit.
  if (actor.isSuperAdministrator === true) return "allow_global_review";

  if (target.isProtectedAdministrator) return "deny_target";
  // No implicit delegation from legacy roles, team/unit-level assignments
  // or malformed composite organization administrator grants.
  const orgScopes = actor.scopes.filter(scope =>
    scope.roleCode === "administrador" && scope.defaultScope === "organizacao" &&
    isPositiveId(scope.organizationId) && scope.organizationalUnitId == null &&
    scope.teamId == null && verifiedScope(scope));
  if (actor.scopes.length !== 1 || orgScopes.length !== 1) return "deny_actor";
  const organizationId = orgScopes[0].organizationId!;
  // Existing target ownership must be explicit. Unassigned/ambiguous users
  // remain a global administrative workflow.
  if (target.currentScopes.length === 0 ||
      !target.currentScopes.every(scope => safeOperationalScope(scope, organizationId, permissions)))
    return "deny_target";
  if (requested.defaultScope === "global" || requested.organizationId !== organizationId) return "deny_scope";
  if (!safeOperationalScope(requested, organizationId, permissions)) return "deny_permission";
  return "allow_organization_review";
}
