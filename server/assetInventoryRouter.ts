import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { assertOrganizationPermission, assertTeamScope } from "./accessControl";
import { assertCanEditIncident } from "./authorization";
import { getIncidentByCodeForTenant, requireActiveTenant } from "./tenantOperational";
import { createAssetInventoryClient, type AssetInventoryClientError, type AssetInventoryIdentity } from "./assetInventoryClient";
import { ENV } from "./_core/env";
import { protectedProcedure, router } from "./_core/trpc";

const assetProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!ctx.user?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  return next({ ctx: { ...ctx, user: ctx.user } });
});

function client() {
  if (!ENV.assetInventoryBaseUrl) {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Motor de Ativos não configurado." });
  }
  return createAssetInventoryClient({
    baseUrl: ENV.assetInventoryBaseUrl,
    timeoutMs: Number(ENV.assetInventoryTimeoutMs || 3000),
  });
}

function correlationIdFrom(header: string | string[] | undefined): string {
  if (typeof header === "string" && header.trim()) return header.trim();
  return randomUUID();
}

type AssetContext = {
  user: Parameters<typeof requireActiveTenant>[0];
  req: Parameters<typeof requireActiveTenant>[1] & { headers: Record<string, string | string[] | undefined> };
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

function translateClientError(error: unknown): never {
  const candidate = error as Partial<AssetInventoryClientError>;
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
    await identityFor(ctx);
    return { enabled: Boolean(ENV.assetInventoryBaseUrl), webUrl: ENV.assetInventoryWebUrl };
  }),
  search: assetProcedure.input(z.object({ query: z.string().trim().min(1).max(200) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      return await client().search(identity, { query: input.query, page: 1, pageSize: 10 });
    } catch (error) {
      translateClientError(error);
    }
  }),
  detail: assetProcedure.input(z.object({ assetId: z.string().trim().min(1).max(128) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      const api = client();
      const asset = await api.getById(identity, input.assetId);
      let location: { latitude: number; longitude: number } | null = null;
      try {
        const found = await api.getLocation(identity, input.assetId);
        location = { latitude: found.latitude, longitude: found.longitude };
      } catch (error) {
        const candidate = error as Partial<AssetInventoryClientError>;
        if (!(candidate.code === "asset_inventory.request_failed" && candidate.status === 404)) throw error;
      }
      return { ...asset, ...(location ?? {}) };
    } catch (error) {
      translateClientError(error);
    }
  }),
  linkOccurrence: assetProcedure.input(z.object({ assetId: z.string().trim().min(1).max(128), incidentReference: z.string().trim().min(1).max(100) })).mutation(async ({ ctx, input }) => {
    try {
      const identity = await identityFor(ctx);
      const referenceId = await authorizedOccurrenceReference(ctx, Number(identity.tenantId), input.incidentReference);
      return await client().linkDispatchReference(identity, input.assetId, {
        referenceType: "occurrence",
        referenceId,
        idempotencyKey: `${identity.tenantId}:occurrence:${referenceId}`,
      });
    } catch (error) {
      translateClientError(error);
    }
  }),
});
