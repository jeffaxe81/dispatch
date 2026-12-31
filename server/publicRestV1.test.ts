import type { AddressInfo } from "node:net";
import express from "express";
import { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateRuntimeEnv } from "./_core/env";
import { parseOpenapiDocument } from "./openapi";
import { buildPublicRestV1OpenApiDocument } from "./publicRestV1OpenApi";
import {
  registerPublicRestV1Routes,
  type PublicRestV1AuditRecord,
  type PublicRestV1Deps,
} from "./publicRestV1Router";

async function startTestApp(deps: PublicRestV1Deps) {
  const app = express();
  registerPublicRestV1Routes(app, deps);
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

const activeOperator = {
  id: 17,
  openId: "op-17",
  role: "user" as const,
  operationalRole: "operador" as const,
  teamId: null,
  active: true,
};

const activeAgent = {
  id: 21,
  openId: "ag-21",
  role: "user" as const,
  operationalRole: "agente" as const,
  teamId: 5,
  active: true,
};

describe("Issue #254 — API REST pública v1 (somente leitura, opt-in) e OpenAPI 3.1.0", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length) {
      const close = closers.pop();
      if (close) await close();
    }
  });

  it("gera documento OpenAPI 3.1.0 versionado válido, compatível com parseOpenapiDocument e sem segredos", () => {
    const doc = buildPublicRestV1OpenApiDocument();
    expect(doc.openapi).toBe("3.1.0");
    expect(doc["x-auto-activation"]).toBe(false);
    expect(doc["x-release-status"]).toBe("NO_GO");
    expect(Object.keys(doc.paths)).toEqual([
      "/api/v1/openapi.json",
      "/api/v1/incidents",
      "/api/v1/incidents/{incidentId}",
      "/api/v1/field/assignments",
    ]);

    const parsed = parseOpenapiDocument(JSON.stringify(doc), "json");
    expect(parsed.openapiVersion).toBe("3.1.0");
    expect(parsed.operations).toHaveLength(4);
    expect(parsed.operations.every(op => op.method === "GET")).toBe(true);
  });

  it("falha fechado (404) por padrão quando AXE_PUBLIC_REST_V1_ENABLED não está habilitado", async () => {
    const srv = await startTestApp({ enabled: false });
    closers.push(srv.close);

    const res = await fetch(`${srv.baseUrl}/api/v1/incidents`);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const body = await res.json();
    expect(body.error).toBe("PUBLIC_REST_V1_DISABLED");
  });

  it("bloqueia habilitação da API REST pública v1 em produção sem homologação e GO formal", () => {
    expect(() =>
      validateRuntimeEnv({
        appId: "",
        cookieSecret: "A".repeat(32),
        databaseUrl: "mysql://user:pass@127.0.0.1:3306/dispatch",
        oAuthServerUrl: "",
        oAuthPortalUrl: "",
        ownerOpenId: "",
        localAdminUsername: "admin_ops",
        localAdminPassword: "LongEnoughSyntheticValue1!",
        isProduction: true,
        forgeApiUrl: "",
        forgeApiKey: "",
        storageHealthcheckKey: "",
        assetInventoryBaseUrl: "",
        assetInventoryWebUrl: "",
        assetInventoryTenantId: "",
        assetInventoryClientsJson: "",
        assetInventoryTimeoutMs: "3000",
        assetInventoryOutboxEnabled: false,
        assetInventoryOutboxCredentialsJson: "",
        assetInventoryHomologationEnabled: false,
        assetInventoryHomologationApiKey: "",
        assetInventoryHomologationMysqlUrl: "",
        assetInventoryHomologationStatePath: "",
        alrtIngressMode: "desativado",
        alrtIngressApiKey: "",
        alrtIngressHmacSecret: "",
        alrtIngressTimestampToleranceSeconds: "300",
        alrtIngressRateLimit: "60",
        publicRestV1Enabled: true,
        publicRestV2MutationsEnabled: false,
        trustProxy: false,
      }),
    ).toThrow(/AXE_PUBLIC_REST_V1_ENABLED/);
  });

  it("recusa origem cross-site (403), métodos não-GET (405) e requisições não autenticadas (401)", async () => {
    const srv = await startTestApp({
      enabled: true,
      authenticate: async () => null,
    });
    closers.push(srv.close);

    const corsRes = await fetch(`${srv.baseUrl}/api/v1/incidents`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(corsRes.status).toBe(403);
    expect(corsRes.headers.get("access-control-allow-origin")).toBeNull();

    const postRes = await fetch(`${srv.baseUrl}/api/v1/incidents`, { method: "POST" });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("allow")).toBe("GET");

    const unauthRes = await fetch(`${srv.baseUrl}/api/v1/incidents`);
    expect(unauthRes.status).toBe(401);
  });

  it("lista ocorrências paginadas por tenant com snapshotVersion, valida parâmetros (422) e audita sem PII", async () => {
    const audits: PublicRestV1AuditRecord[] = [];
    const createdAt = new Date("2026-12-31T08:00:00.000Z");
    const srv = await startTestApp({
      enabled: true,
      now: () => Date.parse("2026-12-31T09:00:00.000Z"),
      authenticate: async () => activeOperator,
      requireTenant: async () => 10,
      resolveTeamFilter: async () => undefined,
      listIncidents: async (tenantId, input) => {
        expect(tenantId).toBe(10);
        expect(input.page).toBe(1);
        expect(input.pageSize).toBe(2);
        return {
          total: 3,
          rows: [
            {
              incident: {
                id: 101,
                code: "OCO-101",
                category: "Atendimento",
                status: "triagem",
                priority: "alta",
                statusRevision: 4,
                assignedTeamId: null,
                createdAt,
              },
              teamCode: null,
            },
          ],
        };
      },
      auditRead: record => {
        audits.push(record);
      },
    });
    closers.push(srv.close);

    const invalidRes = await fetch(`${srv.baseUrl}/api/v1/incidents?pageSize=999`);
    expect(invalidRes.status).toBe(422);

    const okRes = await fetch(`${srv.baseUrl}/api/v1/incidents?page=1&pageSize=2`);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("x-api-version")).toBe("v1");
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    const payload = await okRes.json();
    expect(payload.apiVersion).toBe("v1");
    expect(payload.tenantId).toBe(10);
    expect(payload.snapshotVersion).toMatch(/^v1-[a-f0-9]{16}$/);
    expect(payload.pagination).toEqual({ page: 1, pageSize: 2, total: 3, hasNextPage: true });
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toEqual({
      id: 101,
      code: "OCO-101",
      category: "Atendimento",
      status: "triagem",
      priority: "alta",
      statusRevision: 4,
      teamCode: null,
      createdAt: createdAt.toISOString(),
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      route: "GET /api/v1/incidents",
      actorUserId: 17,
      tenantId: 10,
      statusCode: 200,
      itemCount: 1,
    });
  });

  it("isola ocorrência por tenant (404), rejeita acesso sem permissão (403) e aplica rate limit (429)", async () => {
    let clock = Date.parse("2026-12-31T09:00:00.000Z");
    const assertViewPermission = vi.fn(async () => undefined);
    // O registro 999 existe, mas pertence exclusivamente a outro tenant.
    const getIncident = vi.fn(async (tenantId: number, id: number) => {
      if (tenantId !== 20 || id !== 999) return undefined;
      return {
        incident: {
          id,
          code: "OCO-999",
          category: "Fixture",
          status: "triagem",
          priority: "alta",
          statusRevision: 1,
          assignedTeamId: null,
          createdAt: new Date("2026-12-31T08:00:00.000Z"),
        },
        teamCode: null,
      };
    });
    const srv = await startTestApp({
      enabled: true,
      rateLimitMax: 2,
      rateLimitWindowMs: 60_000,
      now: () => clock,
      authenticate: async () => activeOperator,
      requireTenant: async () => 10,
      assertViewPermission,
      getIncident,
    });
    closers.push(srv.close);

    const notFound = await fetch(`${srv.baseUrl}/api/v1/incidents/999`);
    expect(notFound.status).toBe(404);
    expect(getIncident).toHaveBeenCalledTimes(1);
    expect(getIncident).toHaveBeenCalledWith(10, 999);
    expect(await notFound.json()).toMatchObject({ error: "NOT_FOUND" });

    assertViewPermission.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN", message: "Sem permissão." }));
    const forbidden = await fetch(`${srv.baseUrl}/api/v1/incidents/100`);
    expect(forbidden.status).toBe(403);
    expect(getIncident).toHaveBeenCalledTimes(1);

    const limited = await fetch(`${srv.baseUrl}/api/v1/incidents/100`);
    expect(limited.status).toBe(429);
    expect(getIncident).toHaveBeenCalledTimes(1);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    clock += 61_000;
    const afterWindow = await fetch(`${srv.baseUrl}/api/v1/incidents/999`);
    expect(afterWindow.status).toBe(404);
    expect(getIncident).toHaveBeenCalledTimes(2);
    expect(getIncident).toHaveBeenLastCalledWith(10, 999);
  });

  it("retorna atribuições de campo v1 somente para agente autenticado com equipe e rejeita não-agente (403)", async () => {
    let currentUser: typeof activeOperator | typeof activeAgent = activeOperator;
    const srv = await startTestApp({
      enabled: true,
      authenticate: async () => currentUser,
      requireTenant: async () => 10,
      assertViewPermission: async () => undefined,
      listFieldAssignments: async () => ({
        nextCursor: "cur-2",
        rows: [
          { incident: { id: 55, code: "OCO-55", status: "aceita", priority: "media", statusRevision: 3 } },
        ],
      }),
    });
    closers.push(srv.close);

    const nonAgent = await fetch(`${srv.baseUrl}/api/v1/field/assignments`);
    expect(nonAgent.status).toBe(403);

    currentUser = activeAgent;
    const agentRes = await fetch(`${srv.baseUrl}/api/v1/field/assignments?pageSize=10`);
    expect(agentRes.status).toBe(200);
    const body = await agentRes.json();
    expect(body.apiVersion).toBe("v1");
    expect(body.nextCursor).toBe("cur-2");
    expect(body.snapshotVersion).toMatch(/^v1-[a-f0-9]{16}$/);
    expect(body.items).toEqual([
      { id: 55, code: "OCO-55", status: "aceita", priority: "media", statusRevision: 3 },
    ]);
  });
});
