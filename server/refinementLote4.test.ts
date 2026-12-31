import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearTenantScopedBrowserCaches } from "../client/src/lib/dispatchSensitiveStorage";
import { AUTH_SESSION_REVOCATION_STORAGE_KEY, broadcastSessionRevocation } from "../client/src/_core/hooks/useAuth";
import { redactSecretsForLog } from "../shared/logRedaction";
import { validateRuntimeEnv } from "./_core/env";
import {
  isLoginTemporarilyLocked,
  LOGIN_LOCKOUT_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  nextLoginFailure,
} from "./localAuth";
import { parseOpenapiDocument } from "./openapi";
import {
  issuePublicRestBearerToken,
  verifyPublicRestBearerToken,
} from "./publicRestV1Auth";
import {
  assertOpenApiV1BackwardCompatible,
  buildPublicRestV1OpenApiDocument,
} from "./publicRestV1OpenApi";
import { registerPublicRestV1Routes, type PublicRestV1Deps } from "./publicRestV1Router";
import {
  computeControlledRetryDelayMs,
  sanitizeWebhookDeliveryLog,
  signWebhookPayload,
  verifyWebhookSignature,
} from "./publicRestV3WebhookSecurity";

const root = path.resolve(import.meta.dirname, "..");

function createMemoryStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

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

describe("Lote 4 — Refinamentos #259 (R019–R020, R025–R028, R030, R072–R080) e #254 V2/V3", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length) {
      const close = closers.pop();
      if (close) await close();
    }
  });

  describe("R019 & R020 — Isolamento de filtros salvos e limpeza de cache na troca de tenant", () => {
    it("isola listagem e exclusão de filtros salvos pelo tenant ativo no roteador (R019)", () => {
      const routerSource = fs.readFileSync(path.join(root, "server/tenantAwareAppRouter.ts"), "utf8");
      const tenantSource = fs.readFileSync(path.join(root, "server/tenantOperational.ts"), "utf8");
      expect(routerSource).toContain("listDashboardSavedFiltersForTenant(tenantId, ctx.user.id)");
      expect(routerSource).toContain("deleteDashboardFilterForTenant(tenantId, ctx.user.id, input.filterId)");
      expect(tenantSource).toContain("eq(teams.organizationId, tenantId)");
      expect(tenantSource).toContain("or(isNull(dashboardSavedFilters.teamId), isNotNull(teams.id))");
    });

    it("limpa caches client-side escopados ao trocar de empresa preservando activeOrganizationId e tema (R020)", () => {
      const local = createMemoryStorage({
        "dispatch.activeOrganizationId": "10",
        "dispatch.theme": "dark",
        "dispatch.offline.snapshot.1": "{\"items\":[]}",
        "dispatch.kanban.views.v1.7.10": "[]",
        "axe-dispatch-local-user": "stale",
      });
      const session = createMemoryStorage({
        "dispatch.offline.draft.1": "rascunho",
        "unrelated.key": "keep",
      });

      const cleared = clearTenantScopedBrowserCaches({ localStorage: local, sessionStorage: session });
      expect(cleared.local).toContain("dispatch.offline.snapshot.1");
      expect(cleared.local).toContain("dispatch.kanban.views.v1.7.10");
      expect(cleared.local).toContain("axe-dispatch-local-user");
      expect(local.snapshot()).toEqual({
        "dispatch.activeOrganizationId": "10",
        "dispatch.theme": "dark",
      });
      expect(session.snapshot()).toEqual({ "unrelated.key": "keep" });

      const shell = fs.readFileSync(path.join(root, "client/src/components/TenantBoundaryShell.tsx"), "utf8");
      expect(shell).toContain("clearTenantScopedBrowserCaches(window)");
      expect(shell).toContain("utils.invalidate()");
    });
  });

  describe("R025, R026, R027, R028 & R030 — Sessões, lockout, multi-aba e redação de logs", () => {
    it("serializa registro de sessão de login e troca de papel no mesmo row lock de users (R025)", () => {
      const sessionsSrc = fs.readFileSync(path.join(root, "server/localAuthSessions.ts"), "utf8");
      const dbLegacySrc = fs.readFileSync(path.join(root, "server/dbLegacy.ts"), "utf8");
      expect(sessionsSrc).toContain(".from(users)");
      expect(sessionsSrc).toContain('.for("update")');
      expect(dbLegacySrc).toContain("Session registration uses this same user-row lock.");
    });

    it("bloqueia UI em falha remota de logout e sincroniza revogação entre abas via storage event (R026/R027)", () => {
      const local = createMemoryStorage({});
      broadcastSessionRevocation({ localStorage: local }, 1700000000000);
      expect(local.getItem(AUTH_SESSION_REVOCATION_STORAGE_KEY)).toBe("1700000000000");

      const authHook = fs.readFileSync(path.join(root, "client/src/_core/hooks/useAuth.ts"), "utf8");
      expect(authHook).toContain("setLogoutRemoteFailed(true)");
      expect(authHook).toContain("const user = logoutRemoteFailed ? null : (meQuery.data ?? null)");
      expect(authHook).toContain('window.addEventListener("storage", onStorage)');
      expect(authHook).toContain("broadcastSessionRevocation(window)");
    });

    it("aplica bloqueio temporário após 5 falhas consecutivas e respeita expiração (R028)", () => {
      const now = new Date("2026-12-31T10:00:00.000Z");
      expect(MAX_FAILED_LOGIN_ATTEMPTS).toBe(5);
      expect(nextLoginFailure(3, now).lockedUntil).toBeNull();
      const fifth = nextLoginFailure(4, now);
      expect(fifth.failedLoginAttempts).toBe(5);
      expect(fifth.lockedUntil?.getTime()).toBe(now.getTime() + LOGIN_LOCKOUT_MS);
      expect(isLoginTemporarilyLocked(fifth.lockedUntil, new Date(now.getTime() + 60_000))).toBe(true);
      expect(isLoginTemporarilyLocked(fifth.lockedUntil, new Date(now.getTime() + LOGIN_LOCKOUT_MS))).toBe(false);
    });

    it("redige tokens, JWT, senhas, hashes scrypt e chaves sensíveis em objetos, erros e ciclos (R030)", () => {
      const cyclic: Record<string, unknown> = {
        authorization: "Bearer synthetic_example_value_123456",
        nested: {
          password: "synthetic-example-value",
          note: "Falha com scrypt$salt123$digest456 e Bearer synthetic_inline_token_999",
          ok: "campo_seguro",
        },
        err: new Error("JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIz"),
      };
      cyclic.self = cyclic;

      const redacted = redactSecretsForLog(cyclic) as Record<string, unknown>;
      const serialized = JSON.stringify(redacted);
      expect(redacted.authorization).toBe("[REDACTED]");
      expect((redacted.nested as Record<string, unknown>).password).toBe("[REDACTED]");
      expect((redacted.nested as Record<string, unknown>).ok).toBe("campo_seguro");
      expect(redacted.self).toBe("[CIRCULAR]");
      expect(serialized).not.toContain("synthetic_example_value_123456");
      expect(serialized).not.toContain("synthetic-example-value");
      expect(serialized).not.toContain("digest456");
      expect(serialized).not.toContain("c2lnbmF0dXJlMTIz");
    });
  });

  describe("R072, R073 & #254 V2 — Bearer escopado próprio, OpenAPI compatível e mutações idempotentes", () => {
    const signingKey = "K".repeat(48);

    it("emite e valida token Bearer próprio escopado, rejeita revogados e impede escape de tenant (R072)", async () => {
      const revoked = new Set<string>();
      const token = await issuePublicRestBearerToken(
        {
          userId: 33,
          tenantId: 10,
          teamId: 5,
          operationalRole: "agente",
          scopes: ["field.read", "incidents.read"],
          ttlSeconds: 300,
        },
        signingKey,
      );
      const claims = await verifyPublicRestBearerToken(token, signingKey);
      expect(claims).not.toBeNull();
      expect(claims?.tenantId).toBe(10);
      expect(claims?.scopes).toEqual(["field.read", "incidents.read"]);

      const srv = await startTestApp({
        enabled: true,
        bearerSigningKey: signingKey,
        isBearerTokenRevoked: jti => revoked.has(jti),
        listFieldAssignments: async (tenantId, user) => {
          expect(tenantId).toBe(10);
          expect(user.teamId).toBe(5);
          return {
            nextCursor: null,
            rows: [{ incident: { id: 77, code: "OCO-77", status: "aceita", priority: "alta", statusRevision: 2 } }],
          };
        },
      });
      closers.push(srv.close);

      // Without Bearer token: 401
      const noToken = await fetch(`${srv.baseUrl}/api/v1/field/assignments`);
      expect(noToken.status).toBe(401);

      // Valid Bearer token with mismatched x-organization-id header: 403
      const wrongTenant = await fetch(`${srv.baseUrl}/api/v1/field/assignments`, {
        headers: { Authorization: `Bearer ${token}`, "x-organization-id": "99" },
      });
      expect(wrongTenant.status).toBe(403);

      // Valid Bearer token lacking openapi.read scope: 403
      const missingScope = await fetch(`${srv.baseUrl}/api/v1/openapi.json`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(missingScope.status).toBe(403);

      // Valid Bearer token on authorized endpoint: 200
      const ok = await fetch(`${srv.baseUrl}/api/v1/field/assignments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(ok.status).toBe(200);

      // After revoking jti: 401
      revoked.add(claims!.jti);
      const afterRevoke = await fetch(`${srv.baseUrl}/api/v1/field/assignments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(afterRevoke.status).toBe(401);
    });

    it("mantém compatibilidade retroativa do OpenAPI v1 ao habilitar V2 e reprova quebra de contrato (R073)", () => {
      const v1 = buildPublicRestV1OpenApiDocument({ includeV2Mutations: false });
      const v2 = buildPublicRestV1OpenApiDocument({ includeV2Mutations: true });

      expect(() => assertOpenApiV1BackwardCompatible(v1, v2)).not.toThrow();
      const parsed = parseOpenapiDocument(JSON.stringify(v2), "json");
      expect(parsed.operations).toHaveLength(5);

      const brokenPath = structuredClone(v1) as Record<string, unknown>;
      delete (brokenPath.paths as Record<string, unknown>)["/api/v1/incidents"];
      expect(() => assertOpenApiV1BackwardCompatible(v1, brokenPath)).toThrow(/path removido/i);

      const brokenSchema = structuredClone(v1) as Record<string, unknown>;
      ((brokenSchema.components as any).schemas.FieldAssignment.required as string[]).pop();
      expect(() => assertOpenApiV1BackwardCompatible(v1, brokenSchema)).toThrow(/campo obrigatório removido/i);
    });

    it("executa mutação V2 idempotente com expectedRevision, reconcilia replay, detecta conflito 409 e bloqueia em produção (#254 V2)", async () => {
      const token = await issuePublicRestBearerToken(
        {
          userId: 33,
          tenantId: 10,
          teamId: 5,
          operationalRole: "agente",
          scopes: ["field.transition"],
          ttlSeconds: 300,
        },
        signingKey,
      );

      const executeFieldAction = vi.fn(async input => {
        if (input.expectedRevision !== 2) {
          throw new TRPCError({ code: "CONFLICT", message: "Revisão divergente." });
        }
        return {
          incidentId: input.incidentId,
          code: "OCO-77",
          status: input.nextStatus,
          statusRevision: 3,
        };
      });

      const srv = await startTestApp({
        enabled: true,
        mutationsEnabled: true,
        bearerSigningKey: signingKey,
        executeFieldAction,
      });
      closers.push(srv.close);

      const url = `${srv.baseUrl}/api/v1/field/assignments/77/actions`;
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "cmd-field-77-rev2-0001",
      };

      // Illegal transition (triagem -> concluida) -> 422
      const illegal = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          expectedStatus: "triagem",
          expectedRevision: 2,
          nextStatus: "concluida",
          note: "Tentativa inválida",
        }),
      });
      expect(illegal.status).toBe(422);

      // First valid execution -> 200, replayed: false
      const validBody = JSON.stringify({
        expectedStatus: "aceita",
        expectedRevision: 2,
        nextStatus: "em_atendimento",
        note: "Equipe chegou ao local",
      });
      const first = await fetch(url, { method: "POST", headers, body: validBody });
      expect(first.status).toBe(200);
      const firstJson = await first.json();
      expect(firstJson.replayed).toBe(false);
      expect(firstJson.result.statusRevision).toBe(3);
      expect(executeFieldAction).toHaveBeenCalledTimes(1);

      // Exact retry with same Idempotency-Key and payload -> 200, replayed: true, NO second execution
      const replay = await fetch(url, { method: "POST", headers, body: validBody });
      expect(replay.status).toBe(200);
      const replayJson = await replay.json();
      expect(replayJson.replayed).toBe(true);
      expect(replayJson.result.statusRevision).toBe(3);
      expect(executeFieldAction).toHaveBeenCalledTimes(1);

      // Same Idempotency-Key with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
      const conflictKey = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          expectedStatus: "aceita",
          expectedRevision: 2,
          nextStatus: "em_atendimento",
          note: "Payload alterado indevidamente",
        }),
      });
      expect(conflictKey.status).toBe(409);

      // New key with stale revision -> 409 CONFLICT
      const staleRev = await fetch(url, {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "cmd-field-77-rev1-0002" },
        body: JSON.stringify({
          expectedStatus: "aceita",
          expectedRevision: 1,
          nextStatus: "em_atendimento",
          note: "Revisão obsoleta",
        }),
      });
      expect(staleRev.status).toBe(409);

      // Production env validation rejects AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED=true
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
          publicRestV1Enabled: false,
          publicRestV2MutationsEnabled: true,
          trustProxy: false,
        }),
      ).toThrow(/AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED/);
    });
  });

  describe("R076, R077, R080 & #254 V3 — Webhooks assinados HMAC, antirreplay, logs e documentação", () => {
    it("assina, valida HMAC-SHA256 em tempo constante, bloqueia replay/expirado e redige logs (R076/R077)", () => {
      const secret = "S".repeat(32);
      const deliveryId = "wh-delivery-20261231-0001";
      const timestamp = 1_798_700_000;
      const payload = JSON.stringify({ event: "incident.updated", incidentId: 77, revision: 3 });
      const signature = signWebhookPayload({ secret, timestampSeconds: timestamp, deliveryId, payload });
      const seen = new Set<string>();

      const valid = verifyWebhookSignature({
        secret,
        timestampHeader: String(timestamp),
        deliveryIdHeader: deliveryId,
        signatureHeader: signature,
        payload,
        nowSeconds: timestamp + 20,
        seenDeliveryIds: seen,
      });
      expect(valid).toEqual({ ok: true, deliveryId, timestampSeconds: timestamp });

      // Duplicate deliveryId rejected (R076)
      const duplicate = verifyWebhookSignature({
        secret,
        timestampHeader: String(timestamp),
        deliveryIdHeader: deliveryId,
        signatureHeader: signature,
        payload,
        nowSeconds: timestamp + 25,
        seenDeliveryIds: seen,
      });
      expect(duplicate).toEqual({ ok: false, reason: "DUPLICATE_DELIVERY" });

      // Expired timestamp rejected
      const expired = verifyWebhookSignature({
        secret,
        timestampHeader: String(timestamp - 500),
        deliveryIdHeader: "wh-delivery-20261231-0002",
        signatureHeader: signature,
        payload,
        nowSeconds: timestamp,
      });
      expect(expired).toEqual({ ok: false, reason: "TIMESTAMP_OUT_OF_WINDOW" });

      // Tampered payload rejected
      const tampered = verifyWebhookSignature({
        secret,
        timestampHeader: String(timestamp),
        deliveryIdHeader: "wh-delivery-20261231-0003",
        signatureHeader: signature,
        payload: `${payload} `,
        nowSeconds: timestamp,
      });
      expect(tampered).toEqual({ ok: false, reason: "SIGNATURE_MISMATCH" });

      // Controlled retry backoff schedule stops after maxAttempts
      expect(computeControlledRetryDelayMs(1)).toBe(2000);
      expect(computeControlledRetryDelayMs(2)).toBe(4000);
      expect(computeControlledRetryDelayMs(4)).toBe(16000);
      expect(computeControlledRetryDelayMs(5)).toBeNull();

      // Sanitized delivery log strips secret and signature (R077)
      const safeLog = sanitizeWebhookDeliveryLog({
        deliveryId,
        statusCode: 200,
        hmacSecret: secret,
        signature,
        authorization: "Bearer synthetic_token_value_1234",
      });
      expect(safeLog.deliveryId).toBe(deliveryId);
      expect(safeLog.hmacSecret).toBe("[REDACTED]");
      expect(safeLog.signature).toBe("[REDACTED]");
      expect(safeLog.authorization).toBe("[REDACTED]");
    });

    it("mantém documentação de contrato cliente cobrindo auth, tenant, paginação, erros e idempotência (R080)", () => {
      const doc = fs.readFileSync(path.join(root, "docs/api/PUBLIC_REST_V1_V3_CONTRACT.md"), "utf8");
      expect(doc).toContain("Authorization: Bearer");
      expect(doc).toContain("x-organization-id");
      expect(doc).toContain("snapshotVersion");
      expect(doc).toContain("Idempotency-Key");
      expect(doc).toContain("expectedRevision");
      expect(doc).toContain("X-AXE-Signature");
      expect(doc).toContain("GLOBAL NO_GO");
    });
  });
});
