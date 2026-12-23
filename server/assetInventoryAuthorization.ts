import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { incidents, organizations, organizationalUnits, teams, users, type User } from "../drizzle/schema";
import { incidentTenantScopes } from "../drizzle/tenantScopeSchema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { assertLockedMutationTarget, getLockedMutationPermission } from "./accessControl";
import { assertCanEditIncident } from "./authorization";
import { getDb } from "./db";
import { assertOperationalSessionAtWriteBoundary, hashLocalSessionId, type LocalSessionIdentity } from "./localAuthSessions";
import { ENV } from "./_core/env";

type ActorSnapshot = Pick<User, "id" | "role" | "operationalRole" | "teamId">;
type InventoryRoute = "config" | "search" | "detail" | "linkOccurrence";

export interface InventoryBoundaryInput {
  actor: ActorSnapshot;
  session: LocalSessionIdentity;
  tenantId: number;
  route: InventoryRoute;
  referenceId?: string;
}

/** A short local authorization transaction. Never hold database locks across
 * Inventory HTTP I/O. Re-enter this boundary before each outbound request
 * and before releasing an upstream result to the caller. */
export async function authorizeInventoryBoundary(input: InventoryBoundaryInput): Promise<string | undefined> {
  const { actor, session, tenantId, route, referenceId } = input;
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0 ||
      (route === "linkOccurrence") !== (referenceId !== undefined))
    throw new TRPCError({ code: "BAD_REQUEST", message: "Contexto de Inventário inválido." });
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Autorização de Inventário indisponível." });

  return db.transaction(async tx => {
    // Match the existing operational lock order: actor, session, grants,
    // resource, team and organization. All are current locking reads.
    const [current] = await tx.select().from(users).where(eq(users.id, actor.id)).limit(1).for("update");
    await assertOperationalSessionAtWriteBoundary({
      identity: session, actorUserId: actor.id, lockUser: async () => current,
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt, revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(session.jti))).limit(1).for("update"))[0],
    });
    if (!current || current.role !== actor.role || current.operationalRole !== actor.operationalRole || current.teamId !== actor.teamId)
      throw new TRPCError({ code: "FORBIDDEN", message: "Vínculo operacional alterado. Valide o acesso novamente." });

    const readScope = await getLockedMutationPermission(tx, current, "occurrences.view", "assetInventory." + route);
    const writePermission = current.operationalRole === "despachador" || current.operationalRole === "supervisor"
      ? "occurrences.assign" : "occurrences.edit";
    if (route === "linkOccurrence" && current.operationalRole === "agente")
      throw new TRPCError({ code: "FORBIDDEN", message: "Perfil sem permissão para vincular ativos à ocorrência." });
    const writeScope = route === "linkOccurrence"
      ? await getLockedMutationPermission(tx, current, writePermission) : undefined;
    const incident = referenceId === undefined ? undefined : (await tx.select({ incident: incidents })
      .from(incidents)
      .innerJoin(incidentTenantScopes, eq(incidentTenantScopes.incidentId, incidents.id))
      .where(and(eq(incidents.code, referenceId), eq(incidentTenantScopes.organizationId, tenantId)))
      .limit(1).for("update"))[0]?.incident;
    if (referenceId !== undefined && !incident)
      throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada neste tenant." });

    const teamId = incident?.assignedTeamId;
    const team = teamId == null ? undefined : (await tx.select({
      id: teams.id, active: teams.active, organizationId: teams.organizationId, organizationalUnitId: teams.organizationalUnitId,
    }).from(teams).where(eq(teams.id, teamId)).limit(1).for("share"))[0];
    if (teamId != null && (!team?.active || team.organizationId !== tenantId))
      throw new TRPCError({ code: "FORBIDDEN", message: "Equipe inativa ou fora da empresa autorizada." });

    // Legacy users without dynamic grants must still be members of this
    // active tenant (unless base administrator/configured owner).
    if (!readScope.usesDynamicRoles && current.role !== "admin" &&
        !(ENV.ownerOpenId !== "" && current.openId === ENV.ownerOpenId)) {
      const membership = current.teamId == null ? undefined : (await tx.select({
        organizationId: teams.organizationId, active: teams.active,
      }).from(teams).where(eq(teams.id, current.teamId)).limit(1).for("share"))[0];
      if (!membership?.active || membership.organizationId !== tenantId)
        throw new TRPCError({ code: "FORBIDDEN", message: "Vínculo de empresa revogado." });
    }
    const [org] = await tx.select({ active: organizations.active }).from(organizations)
      .where(eq(organizations.id, tenantId)).limit(1).for("share");
    if (!org?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Empresa operacional inativa." });
    if (team?.organizationalUnitId != null) {
      const [unit] = await tx.select({ active: organizationalUnits.active, organizationId: organizationalUnits.organizationId })
        .from(organizationalUnits).where(eq(organizationalUnits.id, team.organizationalUnitId)).limit(1).for("share");
      if (!unit?.active || unit.organizationId !== tenantId)
        throw new TRPCError({ code: "FORBIDDEN", message: "Unidade operacional fora da empresa autorizada." });
    }

    // Recheck after potential waits for the remaining resource locks.
    if (session.expiresAt.getTime() <= Date.now())
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão expirada. Entre novamente." });
    assertLockedMutationTarget(readScope, undefined, tenantId);
    if (writeScope && incident) {
      assertLockedMutationTarget(writeScope, team, tenantId);
      assertCanEditIncident(current, incident);
    }
    return incident?.code;
  });
}
