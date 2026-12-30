import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { INCIDENT_STATUSES } from "../shared/operations";
import { incidentTenantScopes } from "../drizzle/tenantScopeSchema";
import { getDb } from "./dbLegacy";
import { F284_LAB_POLICY } from "./incidentTransitionCommand";
import { durableSessionEpoch, DURABLE_SESSION_EPOCH_RE, isIncidentDurableLabEnabled } from "./incidentDurableSession";
import { requireActiveTenant } from "./tenantOperational";
import { assertPermission, assertTeamScope } from "./accessControl";
import { requireOperationalSessionIdentity } from "./localAuth";
import { isLocalAuthSessionActive } from "./localAuthSessions";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * F284 laboratory endpoint input. Stricter than the legacy `transition`:
 * a persistent lowercase UUID v4 and the expected status revision are
 * mandatory; only the descriptors allowed by policy D8–D11 are accepted.
 */
export const durableTransitionInputSchema = z.object({
  commandId: z.string().regex(UUID_V4, "commandId deve ser UUID v4 minúsculo."),
  sessionEpoch: z.string().regex(DURABLE_SESSION_EPOCH_RE),
  incidentId: z.number().int().positive().max(2147483647),
  nextStatus: z.enum([...INCIDENT_STATUSES] as [string, ...string[]]).refine(
    s => (F284_LAB_POLICY.allowedNextStatuses as readonly string[]).includes(s),
    "Status fora do comando durável autorizado.",
  ),
  expectedStatus: z.enum([...INCIDENT_STATUSES] as [string, ...string[]]).optional(),
  expectedStatusRevision: z.number().int().positive().max(2147483646),
  expectedAssignedTeamId: z.number().int().positive().max(2147483647),
  note: z.string().trim().min(3).max(1000),
}).strict();

export type DurableTransitionInput = z.infer<typeof durableTransitionInputSchema>;

export type DurableTransitionCaller = {
  user: { id: number; role: string; operationalRole?: string | null; teamId?: number | null };
  req: Parameters<typeof import("./localAuth").requireOperationalSessionIdentity>[0];
};

export type DurableTransitionResponse =
  | { kind: "applied"; ack: DurableAckView }
  | { kind: "replay"; ack: DurableAckView };

export type DurableAckView = {
  id: number; status: string; statusRevision: number; replayed: boolean;
  responsibleAgentId?: number | null; assignedTeamId?: number;
};

/** Read a current scoped equality marker only on the isolated lab route. */
export async function getDurableQueueScope(ctx: {
  user: Parameters<typeof requireActiveTenant>[0];
  req: Parameters<typeof requireOperationalSessionIdentity>[0];
}) {
  if (!isIncidentDurableLabEnabled(process.env))
    throw new TRPCError({code:"FORBIDDEN",message:"Fila durável disponível apenas no laboratório isolado."});
  const user=ctx.user;
  if (!user.active || user.operationalRole!=="agente" || !user.teamId)
    throw new TRPCError({code:"FORBIDDEN",message:"Agente operacional sem equipe confirmada."});
  const organizationId=await requireActiveTenant(user,ctx.req);
  await assertPermission(user,"occurrences.transition");
  await assertTeamScope(user,user.teamId,"occurrences.transition",organizationId);
  const session=await requireOperationalSessionIdentity(ctx.req,user.id);
  if (!(await isLocalAuthSessionActive(session)))
    throw new TRPCError({code:"UNAUTHORIZED",message:"Sessão expirada ou revogada."});
  const scope={actorUserId:user.id,organizationId,teamId:user.teamId};
  return {...scope,sessionEpoch:durableSessionEpoch(session,scope)};
}

/** Tenant mapping read only for the pre-check; the write boundary re-validates under lock. */
export async function getIncidentTenantId(incidentId: number): Promise<number | undefined> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco indisponível." });
  const [row] = await db.select({ organizationId: incidentTenantScopes.organizationId })
    .from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId, incidentId)).limit(1);
  return row?.organizationId;
}

/**
 * Executes the laboratory durable command. The legacy `incidents.transition`
 * procedure stays untouched; this path is reachable only under the isolated
 * lab gate enforced by `transitionIncidentDurableLab` and never promoted to
 * production.
 */
export async function executeDurableTransition(args: {
  ctx: DurableTransitionCaller;
  input: DurableTransitionInput;
  tenantId: number | undefined;
  transitionIncidentDurableLab: typeof import("./dbLegacy").transitionIncidentDurableLab;
  session: Awaited<ReturnType<typeof import("./localAuth").requireOperationalSessionIdentity>>;
}): Promise<DurableTransitionResponse> {
  const { ctx, input, tenantId, session } = args;
  if (!tenantId || !Number.isInteger(tenantId) || tenantId <= 0) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Ocorrência sem empresa operacional confirmada." });
  }
  if (ctx.user.operationalRole!=="agente" || ctx.user.teamId!==input.expectedAssignedTeamId ||
      input.sessionEpoch!==durableSessionEpoch(session,{actorUserId:ctx.user.id,organizationId:tenantId,teamId:input.expectedAssignedTeamId})) {
    throw new TRPCError({code:"FORBIDDEN",message:"Sessão ou escopo da pendência não corresponde à sessão atual."});
  }
  const result = await args.transitionIncidentDurableLab({
    commandId: input.commandId,
    incidentId: input.incidentId,
    nextStatus: input.nextStatus as never,
    ...(input.expectedStatus === undefined ? {} : { expectedStatus: input.expectedStatus as never }),
    expectedStatusRevision: input.expectedStatusRevision,
    note: input.note,
    expectedAssignedTeamId: input.expectedAssignedTeamId,
    actorUserId: ctx.user.id,
    expectedTenantId: tenantId,
    expectedActor: { role: ctx.user.role as never, operationalRole: ctx.user.operationalRole as never, teamId: ctx.user.teamId as never },
    session,
  });
  if (result.kind === "conflict") {
    throw new TRPCError({ code: "CONFLICT", message: "Comando já utilizado com outro conteúdo." });
  }
  if (result.kind !== "applied" && result.kind !== "replay") {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Resultado não confirmado." });
  }
  const ack = result.ack as DurableAckView & { replayed?: boolean };
  return {
    kind: result.kind,
    ack: {
      id: ack.id, status: ack.status, statusRevision: ack.statusRevision,
      replayed: result.kind === "replay" || ack.replayed === true,
      ...(ack.responsibleAgentId === undefined ? {} : { responsibleAgentId: ack.responsibleAgentId }),
      ...(ack.assignedTeamId === undefined ? {} : { assignedTeamId: ack.assignedTeamId }),
    },
  };
}
