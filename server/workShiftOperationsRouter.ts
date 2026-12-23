import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { requireOperationalSessionIdentity } from "./localAuth";
import type { LocalSessionIdentity } from "./localAuthSessions";
import { protectedProcedure, router } from "./_core/trpc";
import { requireActiveTenant } from "./tenantOperational";
import { resolveWorkShiftOperationsManageScope, resolveWorkShiftOperationsViewScope, resolveWorkShiftOperationsSlaScope, WORK_SHIFT_OPERATIONS_PERMISSIONS } from "./workShiftOperationsAccess";

const pendingStatus = z.enum(["open", "in_review", "waiting_information", "resolved", "no_adjustment_required"]);
const anomalySeverity = z.enum(["info", "warning", "critical"]);

async function mutationSession(req: Parameters<typeof requireOperationalSessionIdentity>[0], actorUserId: number) {
  try { return await requireOperationalSessionIdentity(req, actorUserId); }
  catch { throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão de operação inválida. Entre novamente." }); }
}

export type WorkShiftOperationsRouterDependencies = {
  list(input: { tenantId: number; teamId?: number; status?: z.infer<typeof pendingStatus> }): Promise<unknown>;
  summary(input: { tenantId: number; teamId?: number }): Promise<unknown>;
  claim(input: { tenantId: number; teamId?: number; pendingId: number; actorUserId: number; session: LocalSessionIdentity; expectedVersion: number }): Promise<unknown>;
  setStatus(input: { tenantId: number; teamId?: number; pendingId: number; actorUserId: number; session: LocalSessionIdentity; expectedVersion: number; status: z.infer<typeof pendingStatus>; justification?: string }): Promise<unknown>;
  resolve(input: { tenantId: number; teamId?: number; pendingId: number; actorUserId: number; session: LocalSessionIdentity; expectedVersion: number; resolution: "resolved" | "no_adjustment_required"; justification: string; adjustment?: unknown }): Promise<unknown>;
  listSlaPolicies(input: { tenantId: number }): Promise<unknown>;
  upsertSlaPolicy(input: { tenantId: number; actorUserId: number; session: LocalSessionIdentity; anomalyType?: string; severity?: z.infer<typeof anomalySeverity>; warningAfterMinutes?: number; criticalAfterMinutes: number; escalationAfterMinutes?: number }): Promise<unknown>;
};

export function createWorkShiftOperationsRouter(deps: WorkShiftOperationsRouterDependencies) {
  return router({
    list: protectedProcedure.input(z.object({ teamId: z.number().int().positive().optional(), status: pendingStatus.optional() })).query(async ({ ctx, input }) => {
      const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
      const scope = await resolveWorkShiftOperationsViewScope(ctx.user, input.teamId, activeTenantId);
      return deps.list({ ...scope, status: input.status });
    }),
    summary: protectedProcedure.input(z.object({ teamId: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
      const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
      const scope = await resolveWorkShiftOperationsViewScope(ctx.user, input.teamId, activeTenantId);
      return deps.summary(scope);
    }),
    claim: protectedProcedure.input(z.object({ pendingId: z.number().int().positive(), teamId: z.number().int().positive().optional(), expectedVersion: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
      const scope = await resolveWorkShiftOperationsManageScope(ctx.user, input.teamId, activeTenantId);
      return deps.claim({ ...scope, pendingId: input.pendingId, actorUserId: ctx.user.id, session: await mutationSession(ctx.req, ctx.user.id), expectedVersion: input.expectedVersion });
    }),
    setStatus: protectedProcedure.input(z.object({ pendingId: z.number().int().positive(), teamId: z.number().int().positive().optional(), expectedVersion: z.number().int().positive(), status: pendingStatus, justification: z.string().trim().min(3).max(2000).optional() })).mutation(async ({ ctx, input }) => {
      const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
      const scope = await resolveWorkShiftOperationsManageScope(ctx.user, input.teamId, activeTenantId);
      return deps.setStatus({ ...scope, pendingId: input.pendingId, actorUserId: ctx.user.id, session: await mutationSession(ctx.req, ctx.user.id), expectedVersion: input.expectedVersion, status: input.status, justification: input.justification });
    }),
    resolve: protectedProcedure.input(z.object({ pendingId: z.number().int().positive(), teamId: z.number().int().positive().optional(), expectedVersion: z.number().int().positive(), resolution: z.enum(["resolved", "no_adjustment_required"]), justification: z.string().trim().min(3).max(2000), adjustment: z.unknown().optional() })).mutation(async ({ ctx, input }) => {
      const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
      const scope = await resolveWorkShiftOperationsManageScope(ctx.user, input.teamId, activeTenantId);
      return deps.resolve({ ...scope, pendingId: input.pendingId, actorUserId: ctx.user.id, session: await mutationSession(ctx.req, ctx.user.id), expectedVersion: input.expectedVersion, resolution: input.resolution, justification: input.justification, adjustment: input.adjustment });
    }),
    slaPolicies: router({
      list: protectedProcedure.input(z.object({ teamId: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
        const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
        const scope = await resolveWorkShiftOperationsSlaScope(ctx.user, WORK_SHIFT_OPERATIONS_PERMISSIONS.view, activeTenantId, input.teamId);
        return deps.listSlaPolicies(scope);
      }),
      upsert: protectedProcedure.input(z.object({ teamId: z.number().int().positive().optional(), anomalyType: z.string().trim().min(2).max(48).optional(), severity: anomalySeverity.optional(), warningAfterMinutes: z.number().int().nonnegative().optional(), criticalAfterMinutes: z.number().int().positive(), escalationAfterMinutes: z.number().int().nonnegative().optional() })).mutation(async ({ ctx, input }) => {
        const activeTenantId = await requireActiveTenant(ctx.user, ctx.req);
        const scope = await resolveWorkShiftOperationsSlaScope(ctx.user, WORK_SHIFT_OPERATIONS_PERMISSIONS.manage, activeTenantId, input.teamId);
        const { teamId: _teamId, ...policy } = input;
        return deps.upsertSlaPolicy({ tenantId: scope.tenantId, actorUserId: ctx.user.id, session: await mutationSession(ctx.req, ctx.user.id), ...policy });
      }),
    }),
  });
}
