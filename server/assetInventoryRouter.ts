import { randomUUID } from "node:crypto";
import { authorizeInventoryBoundary } from "./assetInventoryAuthorization";
import { requireOperationalSessionIdentity } from "./localAuth";
import type { TrpcContext } from "./_core/context";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { assertOrganizationPermission, assertTeamScope } from "./accessControl";
import { assertCanEditIncident } from "./authorization";
import { getIncidentByCodeForTenant, requireActiveTenant } from "./tenantOperational";
import { createAssetInventoryClient, type AssetInventoryClientError, type AssetInventoryIdentity } from "./assetInventoryClient";
import { assetInventoryBaseUrl, parseAssetInventoryCredentials } from "./assetInventoryCredentials";
import { ENV } from "./_core/env";
import { protectedProcedure, router } from "./_core/trpc";

const assetProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!ctx.user?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  return next({ ctx: { ...ctx, user: ctx.user } });
});

function clientOptions(identity: AssetInventoryIdentity) {
  try {
    const baseUrl = assetInventoryBaseUrl(ENV.assetInventoryBaseUrl);
    const credentials = parseAssetInventoryCredentials(ENV.assetInventoryClientsJson);
    if (!credentials.has(identity.tenantId)) throw new Error("Missing tenant credential");
    return { baseUrl, credentials, timeoutMs: Number(ENV.assetInventoryTimeoutMs || 3000) };
  } catch {
    // Optional integration: configuration failures do not prevent Dispatch operation.
    return null;
  }
}

function client(identity: AssetInventoryIdentity) {
  const options = clientOptions(identity);
  if (!options) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Motor de Ativos não configurado para esta organização." });
  return createAssetInventoryClient(options);
}

function correlationIdFrom(header: string | string[] | undefined): string {
  if (typeof header === "string" && /^[A-Za-z0-9_.:-]{8,160}$/.test(header)) return header;
  return randomUUID();
}

type AssetContext = {
  user: Parameters<typeof requireActiveTenant>[0];
  req: TrpcContext["req"];
};

async function identityFor(ctx: AssetContext): Promise<AssetInventoryIdentity> {
  const tenantId = await requireActiveTenant(ctx.user, ctx.req);
  // The external catalog is tenant-wide; it has no Dispatch unit/team filter.
  // Do not turn a grant in another tenant (or a narrower grant) into access.
  await assertOrganizationPermission(ctx.user, "occurrences.view", tenantId);
  return {
    tenantId: String(tenantId),
    userId: String(ctx.user.id),
    correlationId: correlationIdFrom(ctx.req.headers["x-correlation-id"]),
  };
}

async function authorizedOccurrenceReference(ctx: AssetContext, tenantId: number, incidentReference: string) {
  if (ctx.user.operationalRole === "agente") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Perfil sem permissão para vincular ativos à ocorrência." });
  }
  const incident = await getIncidentByCodeForTenant(tenantId, incidentReference);
  if (!incident) throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada neste tenant." });
  // Operators must be able to edit their own pre-dispatch incidents.
  // Dispatchers and supervisors may link within their operational assignment scope.
  const permission = ctx.user.operationalRole === "despachador" || ctx.user.operationalRole === "supervisor"
    ? "occurrences.assign" : "occurrences.edit";
  if (incident.assignedTeamId !== null) {
    await assertTeamScope(ctx.user, incident.assignedTeamId, permission, tenantId);
  } else {
    await assertOrganizationPermission(ctx.user, permission, tenantId);
  }
  assertCanEditIncident(ctx.user, incident);
  return incident.code;
}

async function revalidate(ctx: AssetContext, identity: AssetInventoryIdentity,
  route: "config" | "search" | "detail" | "linkOccurrence", referenceId?: string) {
  const session = await requireOperationalSessionIdentity(ctx.req, ctx.user.id).catch(() => {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão de operação inválida. Entre novamente." });
  });
  const currentReference = await authorizeInventoryBoundary({
    actor: ctx.user, session, tenantId: Number(identity.tenantId), route, referenceId,
  });
  if (referenceId !== undefined && currentReference !== referenceId)
    throw new TRPCError({ code: "CONFLICT", message: "Referência da ocorrência alterada. Atualize o contexto." });
}

function translateClientError(error: unknown): never {
  const candidate = error as Partial<AssetInventoryClientError>;
  if (candidate.code === "asset_inventory.invalid_response") {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Resposta inválida do Inventário." });
  }
  if (candidate.code === "asset_inventory.unavailable") {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Inventário indisponível no momento." });
  }
  if (candidate.code === "asset_inventory.request_failed" && candidate.status === 404) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Ativo não encontrado." });
  }
  if (candidate.code === "asset_inventory.request_failed") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Solicitação ao Inventário não aceita." });
  }
  throw error;
}

export const assetInventoryRouter = router({
  config: assetProcedure.query(async ({ ctx }) => {
    const identity = await identityFor(ctx);
    await revalidate(ctx, identity, "config");
    return { enabled: clientOptions(identity) !== null, webUrl: ENV.assetInventoryWebUrl };
  }),
  search: assetProcedure.input(z.object({ query: z.string().trim().min(1).max(200) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      await revalidate(ctx, identity, "search");
      const result = await client(identity).search(identity, { query: input.query, page: 1, pageSize: 10 });
      await revalidate(ctx, identity, "search");
      return result;
    } catch (error) {
      translateClientError(error);
    }
  }),
  detail: assetProcedure.input(z.object({ assetId: z.string().trim().min(1).max(128) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      const api = client(identity);
      await revalidate(ctx, identity, "detail");
      const asset = await api.getById(identity, input.assetId);
      await revalidate(ctx, identity, "detail");
      let location: { latitude: number; longitude: number } | null = null;
      try {
        const found = await api.getLocation(identity, input.assetId);
        location = { latitude: found.latitude, longitude: found.longitude };
      } catch (error) {
        const candidate = error as Partial<AssetInventoryClientError>;
        if (!(candidate.code === "asset_inventory.request_failed" && candidate.status === 404)) throw error;
      }
      await revalidate(ctx, identity, "detail");
      return { ...asset, ...(location ?? {}) };
    } catch (error) {
      translateClientError(error);
    }
  }),
  linkOccurrence: assetProcedure.input(z.object({ assetId: z.string().trim().min(1).max(128), incidentReference: z.string().trim().min(1).max(100) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      const referenceId = await authorizedOccurrenceReference(ctx, Number(identity.tenantId), input.incidentReference);
      await revalidate(ctx, identity, "linkOccurrence", referenceId);
      const result = await client(identity).linkDispatchReference(identity, input.assetId, {
        referenceType: "occurrence",
        referenceId,
        idempotencyKey: `${identity.tenantId}:occurrence:${referenceId}`,
      });
      // The remote command may already be committed. Do not retry or expose
      // its result if the local session/grant changed during I/O.
      await revalidate(ctx, identity, "linkOccurrence", referenceId);
      return result;
    } catch (error) {
      translateClientError(error);
    }
  }),
});
