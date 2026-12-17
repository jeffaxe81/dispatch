import { and, desc, eq, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { workShiftPendingHistory, workShiftPendingItems, workShiftSlaPolicies } from "../drizzle/workShiftSchema";
import { getDb } from "./db";
import { users } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { assertOperationalSessionAtWriteBoundary, hashLocalSessionId, type LocalSessionIdentity } from "./localAuthSessions";
import type { WorkShiftOperationsRouterDependencies } from "./workShiftOperationsRouter";
import { transitionWorkShiftPending } from "./workShiftOperationsDomain";

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  return db;
}

type PendingMutation = {
  tenantId: number;
  teamId?: number;
  pendingId: number;
  actorUserId: number;
  session: LocalSessionIdentity;
  expectedVersion: number;
  status?: "open" | "in_review" | "waiting_information" | "resolved" | "no_adjustment_required";
  justification?: string;
  responsibleUserId?: number | null;
};

function pendingConflict() {
  return new TRPCError({
    code: "CONFLICT",
    message: "Pendência alterada concorrentemente. Atualize a tela e tente novamente.",
  });
}

type WorkShiftTransaction = Parameters<Parameters<Awaited<ReturnType<typeof requireDb>>["transaction"]>[0]>[0];

async function lockOperationalSession(tx: WorkShiftTransaction, input: { actorUserId: number; session: LocalSessionIdentity }) {
  // Keep logout, deactivation and role-change revocations serialized with the mutation.
  // All guarded operational writes acquire the actor before the session, then the target.
  try {
    await assertOperationalSessionAtWriteBoundary({
      identity: input.session,
      actorUserId: input.actorUserId,
      lockUser: async () => (await tx.select({ id: users.id, active: users.active })
        .from(users).where(eq(users.id, input.actorUserId)).limit(1).for("update"))[0],
      lockSession: async () => (await tx.select({
        userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt, revokedAt: localAuthSessions.revokedAt,
      }).from(localAuthSessions).where(eq(localAuthSessions.sessionHash, hashLocalSessionId(input.session.jti)))
        .limit(1).for("update"))[0],
    });
  } catch (error) {
    if (error instanceof Error && [
      "Sessão de operação inválida. Entre novamente.",
      "Acesso operacional revogado. Entre novamente.",
      "Sessão expirada ou revogada. Entre novamente.",
      "Identificador da sessão inválido.",
    ].includes(error.message)) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão expirada ou revogada. Entre novamente." });
    }
    throw error;
  }
}

async function updatePending(input: PendingMutation) {
  const db = await requireDb();
  return db.transaction(async tx => {
    await lockOperationalSession(tx, input);
    const scopeConditions = [
      eq(workShiftPendingItems.id, input.pendingId),
      eq(workShiftPendingItems.tenantId, input.tenantId),
    ];
    if (input.teamId !== undefined) {
      scopeConditions.push(eq(workShiftPendingItems.teamId, input.teamId));
    }
    const scope = and(...scopeConditions);
    // Keep the authorized tenant/team and version check at the write boundary.
    const [current] = await tx.select().from(workShiftPendingItems)
      .where(scope).limit(1).for("update");
    if (!current) return null;
    if (current.version !== input.expectedVersion) throw pendingConflict();

    const status = input.status ?? current.status;
    const transition = transitionWorkShiftPending(current.status, status, input.justification);
    const terminal = status === "resolved" || status === "no_adjustment_required";
    const [writeResult] = await tx.update(workShiftPendingItems).set({
      status: transition.status,
      justification: transition.justification ?? current.justification,
      responsibleUserId: input.responsibleUserId === undefined ? current.responsibleUserId : input.responsibleUserId,
      resolvedByUserId: terminal ? input.actorUserId : current.resolvedByUserId,
      resolvedAt: terminal ? new Date() : current.resolvedAt,
      version: sql`${workShiftPendingItems.version} + 1`,
    }).where(and(...scopeConditions, eq(workShiftPendingItems.version, input.expectedVersion)));
    if (writeResult.affectedRows !== 1) throw pendingConflict();

    const [updated] = await tx.select().from(workShiftPendingItems)
      .where(scope).limit(1).for("update");
    if (!updated || updated.version !== input.expectedVersion + 1) throw pendingConflict();
    // A failure to append history must roll back the state change as well.
    await tx.insert(workShiftPendingHistory).values({
      pendingItemId: input.pendingId,
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      fromStatus: current.status,
      toStatus: updated.status,
      justification: transition.justification ?? input.justification ?? null,
      beforeData: current,
      afterData: updated,
    });
    return updated;
  });
}

export const workShiftOperationsRouterDependencies: WorkShiftOperationsRouterDependencies = {
  async list(input){const db=await requireDb();const conditions=[eq(workShiftPendingItems.tenantId,input.tenantId)];if(input.teamId!==undefined)conditions.push(eq(workShiftPendingItems.teamId,input.teamId));if(input.status!==undefined)conditions.push(eq(workShiftPendingItems.status,input.status));return db.select().from(workShiftPendingItems).where(and(...conditions)).orderBy(desc(workShiftPendingItems.detectedAt));},
  async summary(input){const db=await requireDb();const conditions=[eq(workShiftPendingItems.tenantId,input.tenantId)];if(input.teamId!==undefined)conditions.push(eq(workShiftPendingItems.teamId,input.teamId));const rows=await db.select().from(workShiftPendingItems).where(and(...conditions));const now=Date.now();return {total:rows.length,open:rows.filter(r=>r.status==="open").length,inReview:rows.filter(r=>r.status==="in_review").length,critical:rows.filter(r=>r.severity==="critical"&&r.status!=="resolved"&&r.status!=="no_adjustment_required").length,overdue:rows.filter(r=>r.slaDueAt&&r.slaDueAt.getTime()<now&&r.status!=="resolved"&&r.status!=="no_adjustment_required").length,resolved:rows.filter(r=>r.status==="resolved"||r.status==="no_adjustment_required").length};},
  async claim(input){return updatePending({...input,status:"in_review",responsibleUserId:input.actorUserId,justification:"Pendência assumida para análise."});},
  async setStatus(input){return updatePending(input);},
  async resolve(input){return updatePending({...input,status:input.resolution});},
  async listSlaPolicies(input){const db=await requireDb();return db.select().from(workShiftSlaPolicies).where(and(eq(workShiftSlaPolicies.tenantId,input.tenantId),eq(workShiftSlaPolicies.active,true))).orderBy(workShiftSlaPolicies.anomalyType);},
  async upsertSlaPolicy(input) {
    const db = await requireDb();
    return db.transaction(async tx => {
      await lockOperationalSession(tx, input);
      const [createdId] = await tx.insert(workShiftSlaPolicies).values({
        tenantId: input.tenantId, anomalyType: input.anomalyType ?? null, severity: input.severity ?? null,
        warningAfterMinutes: input.warningAfterMinutes ?? null, criticalAfterMinutes: input.criticalAfterMinutes,
        escalationAfterMinutes: input.escalationAfterMinutes ?? null, active: true,
      }).$returningId();
      if (!createdId) throw new Error("Falha ao persistir política SLA.");
      return (await tx.select().from(workShiftSlaPolicies)
        .where(and(eq(workShiftSlaPolicies.id, createdId.id), eq(workShiftSlaPolicies.tenantId, input.tenantId))).limit(1))[0];
    });
  },
};
