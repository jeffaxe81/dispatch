import { and, eq, inArray } from "drizzle-orm";
import { accessPermissions, accessRoles, organizations, organizationalUnits, rolePermissions, teams, userRoleAssignments, users } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { ENV } from "./_core/env";
import { isCanonicalGlobalScope, isRoleScopeAssignmentValid, type RoleScopeAssignment } from "./accessPolicies";
import { classifyRoleScope } from "./operations/roleScopeInventory";
import { hashLocalSessionId, sessionRegistryAllows, type LocalSessionIdentity } from "./localAuthSessions";
import type { getDb } from "./dbLegacy";
import { evaluateDelegationContract, type DelegationDecision, type DelegationScope } from "./administrativeDelegationContract";

type ReviewDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type ReviewTx = Parameters<Parameters<ReviewDb["transaction"]>[0]>[0];

export type DelegationReviewRequest = {
  /** Must originate from authenticated server context, not request body. */
  identity: LocalSessionIdentity;
  targetUserId: number;
} & (
  | { operation: "assign"; roleId: number; scope: Omit<RoleScopeAssignment, "defaultScope">; expiresAt?: Date | null }
  | { operation: "reactivate" | "deactivate"; assignmentId: number }
);

function positive(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0;
}

function notExpired(expiresAt: Date | null | undefined, now: Date): boolean {
  return expiresAt == null || (expiresAt instanceof Date && Number.isFinite(expiresAt.getTime()) && expiresAt > now);
}

// In write mode every authorization read is a current locking read.
function read<T>(query: PromiseLike<T> & { for(strength: "update"): PromiseLike<T> }, lock: boolean): PromiseLike<T> {
  return lock ? query.for("update") : query;
}

async function readScope(tx: ReviewTx, roleId: number, ids: Omit<RoleScopeAssignment, "defaultScope">, lock: boolean): Promise<DelegationScope | null> {
  const [role] = await read(tx.select({ code: accessRoles.code, defaultScope: accessRoles.defaultScope, active: accessRoles.active })
    .from(accessRoles).where(eq(accessRoles.id, roleId)).limit(1), lock);
  if (!role) return null;
  const organizationId = ids.organizationId ?? null;
  const organizationalUnitId = ids.organizationalUnitId ?? null;
  const teamId = ids.teamId ?? null;
  const scope = { defaultScope: role.defaultScope, organizationId, organizationalUnitId, teamId };
  if (!isRoleScopeAssignmentValid(scope)) return { ...scope, roleCode: role.code,
    relationshipsVerified: false, permissionCodes: [] };
  const organization = organizationId === null ? null : (await read(tx.select({ active: organizations.active })
    .from(organizations).where(eq(organizations.id, organizationId)).limit(1), lock))[0];
  const unit = organizationalUnitId === null ? null : (await read(tx.select({ organizationId: organizationalUnits.organizationId, active: organizationalUnits.active })
    .from(organizationalUnits).where(eq(organizationalUnits.id, organizationalUnitId)).limit(1), lock))[0];
  const team = teamId === null ? null : (await read(tx.select({ organizationId: teams.organizationId, organizationalUnitId: teams.organizationalUnitId, active: teams.active })
    .from(teams).where(eq(teams.id, teamId)).limit(1), lock))[0];
  const reason = classifyRoleScope({ ...scope, organizationExists: organization?.active === true,
    unit: unit?.active ? unit : null, team: team?.active ? team : null });
  // Candidate is conservative: no implicit organization from a team or unit.
  const rows = await read(tx.select({ code: accessPermissions.code }).from(rolePermissions)
    .innerJoin(accessPermissions, eq(rolePermissions.permissionId, accessPermissions.id))
    .where(and(eq(rolePermissions.roleId, roleId), eq(accessPermissions.active, true))).limit(501), lock);
  return { ...scope, roleCode: role.code,
    relationshipsVerified: role.active && reason === "consistent" && rows.length <= 500,
    permissionCodes: rows.length > 500 ? [] : rows.map(row => row.code) };
}

/**
 * Internal evaluation only. Reads authoritative rows in one consistent
 * snapshot and returns a decision, never a write permit. No routes call it.
 * This transaction deliberately does not lock or mutate operational rows.
 */
export async function reviewAdministrativeDelegation(db: ReviewDb, request: DelegationReviewRequest): Promise<DelegationDecision> {
  return db.transaction(tx => evaluateInTransaction(tx, request, false),
    { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** Must be invoked inside the transaction that performs the assignment.
 * Do not cache the decision or use a prior read-only review as permission. */
export async function reviewDelegationForAssignmentWrite(tx: ReviewTx, request: DelegationReviewRequest): Promise<DelegationDecision> {
  return evaluateInTransaction(tx, request, true);
}

async function evaluateInTransaction(tx: ReviewTx, request: DelegationReviewRequest, lock: boolean): Promise<DelegationDecision> {
  if (!positive(request.identity.userId) || !positive(request.targetUserId)) return "deny_actor";
  if (!/^[a-f0-9]{64}$/.test(request.identity.jti) ||
      !(request.identity.expiresAt instanceof Date) ||
      !Number.isFinite(request.identity.expiresAt.getTime())) return "deny_actor";
  if (lock) {
    // Acquire both account locks in deterministic order before session/role rows.
    await tx.select({ id: users.id }).from(users)
      .where(inArray(users.id, [...new Set([request.identity.userId, request.targetUserId])]))
      .orderBy(users.id).for("update");
  }
  const now = new Date();
    const readUser = async (id: number) => (await read(tx.select({
      id: users.id, active: users.active, role: users.role,
      operationalRole: users.operationalRole, openId: users.openId,
    }).from(users).where(eq(users.id, id)).limit(1), lock))[0];
    const actor = await readUser(request.identity.userId);
    if (!actor?.active) return "deny_actor";
    const [session] = await read(tx.select({ userId: localAuthSessions.userId,
      expiresAt: localAuthSessions.expiresAt, revokedAt: localAuthSessions.revokedAt })
      .from(localAuthSessions).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(request.identity.jti))).limit(1), lock);
    if (!sessionRegistryAllows(request.identity, session, now)) return "deny_actor";
    const target = await readUser(request.targetUserId);
    if (!target?.active || actor.id === target.id) return "deny_target";
    const currentScopes = async (id: number) => {
      const rows = await read(tx.select().from(userRoleAssignments)
        .where(and(eq(userRoleAssignments.userId, id), eq(userRoleAssignments.active, true))).limit(2), lock);
      // The single-active-profile model is deliberate; inconsistent history
      // is not a reason to synthesize a legacy delegation grant.
      if (rows.length > 1) return null;
      const scopes: (DelegationScope & { expiresAt: Date | null })[] = [];
      for (const row of rows) {
        const scope = await readScope(tx, row.roleId, row, lock);
        if (!scope) return null;
        scopes.push({ ...scope, expiresAt: row.expiresAt, relationshipsVerified: scope.relationshipsVerified &&
          row.activeUserId === id && notExpired(row.expiresAt, now) });
      }
      return scopes;
    };
    const actorScopes = await currentScopes(actor.id);
    if (!actorScopes || actorScopes.some(scope => !scope.relationshipsVerified)) return "deny_actor";
    const targetScopes = await currentScopes(target.id);
    if (!targetScopes) return "deny_target";
    let requested: DelegationScope | null;
    let requestedExpiry: Date | null | undefined;
    if (request.operation === "assign") {
      if (!positive(request.roleId) || !notExpired(request.expiresAt, now)) return "deny_scope";
      requestedExpiry = request.expiresAt;
      requested = await readScope(tx, request.roleId, request.scope, lock);
    } else {
      if (!positive(request.assignmentId)) return "deny_scope";
      const [assignment] = await read(tx.select().from(userRoleAssignments)
        .where(eq(userRoleAssignments.id, request.assignmentId)).limit(1), lock);
      if (!assignment || assignment.userId !== target.id) return "deny_target";
      if (request.operation === "reactivate" && (assignment.active || !notExpired(assignment.expiresAt, now))) return "deny_scope";
      if (request.operation === "deactivate" && !assignment.active) return "deny_scope";
      requestedExpiry = assignment.expiresAt;
      requested = await readScope(tx, assignment.roleId, assignment, lock);
    }
    if (!requested) return "deny_scope";
    // Locking reads may wait past JWT/grant expiry. Time at the beginning of
    // the review is not sufficient to authorize the eventual write.
    const decisionTime = new Date();
    if (!sessionRegistryAllows(request.identity, session, decisionTime) ||
        actorScopes.some(scope => !notExpired(scope.expiresAt, decisionTime))) return "deny_actor";
    if (request.operation !== "deactivate" && !notExpired(requestedExpiry, decisionTime)) return "deny_scope";
    for (const scope of targetScopes) {
      if (!notExpired(scope.expiresAt, decisionTime)) scope.relationshipsVerified = false;
    }
    const protectedIdentity = (user: typeof actor) => user.role === "admin" ||
      (!!ENV.ownerOpenId && user.openId === ENV.ownerOpenId);
    const superAdministrator = protectedIdentity(actor) || actorScopes.some(scope =>
      scope.roleCode === "super_administrador" && isCanonicalGlobalScope(scope));
    // Explicit grants only for this proposed contract; no legacy wildcard.
    // QA profiles do not provide delegation permissions in this review.
    const permissions = actorScopes.filter(scope => !scope.roleCode.startsWith("homolog_"))
      .flatMap(scope => [...scope.permissionCodes]);
    return evaluateDelegationContract({
      actor: { id: actor.id, active: actor.active, isSuperAdministrator: superAdministrator,
        permissions, scopes: actorScopes },
      target: { id: target.id, active: target.active,
        isProtectedAdministrator: protectedIdentity(target) || target.operationalRole === "administrador" ||
          targetScopes.some(scope => scope.roleCode === "administrador" || scope.roleCode === "super_administrador"),
        currentScopes: targetScopes },
      operation: request.operation, requested,
    });
}
