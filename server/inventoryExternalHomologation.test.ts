import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFileSync } from "node:child_process";

async function loadHarness() {
  return import("../scripts/inventory-external-homologation.mjs");
}

async function withServer(handler: Parameters<typeof createServer>[0], fn: (baseUrl: string) => Promise<void>) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server address unavailable");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    server.close();
    await once(server, "close");
  }
}

describe("inventory external homologation harness", () => {
  it("recusa acesso remoto sem autorização explícita, mesmo durante testes", async () => {
    const { runInventoryExternalHomologation } = await loadHarness();
    await expect(runInventoryExternalHomologation({
      assetMotorBaseUrl: "https://assets.hml.example.org",
      dispatchBaseUrl: "https://dispatch.hml.example.org",
      tenantA: "tenant-a",
      tenantB: "tenant-b",
      userId: "homologation-user",
      incidentReference: "INC-HML-003",
      authToken: "synthetic-no-access",
      timeoutMs: 1000,
    })).rejects.toThrow("INVENTORY_PREFLIGHT_EXPLICIT_APPROVAL_MISSING");
  });

  it.each([false, true])("valida tenant isolation, replay e fail-closed (versão já aplicada: %s)", async alreadyProjected => {
    const { runInventoryExternalHomologation } = await loadHarness();
    const calls: Array<{ url?: string; tenant?: string | string[]; correlation?: string | string[] }> = [];
    const seenEventIds = new Set<string>();
    const asset = { id: "asset-1", tenantId: "tenant-a", code: "PST-001", name: "Poste 001",
      assetType: "poste", status: "ativo", version: 7 };
    const reference = { id: "ref-1", tenantId: asset.tenantId, assetId: asset.id,
      referenceType: "occurrence", referenceId: "INC-HML-001", source: "dispatch",
      idempotencyKey: "tenant-a:occurrence:INC-HML-001" };
    const linkBodies: unknown[] = [];

    await withServer((req, res) => {
      calls.push({ url: req.url, tenant: req.headers["x-tenant-id"], correlation: req.headers["x-correlation-id"] });
      res.setHeader("content-type", "application/json");

      if (req.url?.startsWith("/api/v1/assets?") && req.method === "GET") {
        res.end(JSON.stringify({ items: [asset], page: 1, pageSize: 10, total: 1, totalPages: 1 }));
        return;
      }
      if (req.url === "/api/v1/assets/asset-1" && req.method === "GET") {
        if (req.headers["x-tenant-id"] === "tenant-b") {
          res.statusCode = 404;
          res.end(JSON.stringify({ envelopeVersion: "1", correlationId: req.headers["x-correlation-id"],
            error: { code: "asset.not_found", message: "Asset not found", retryable: false } }));
          return;
        }
        res.end(JSON.stringify(asset));
        return;
      }
      if (req.url === "/api/v1/assets/asset-1/location" && req.method === "GET") {
        res.end(JSON.stringify({ tenantId: asset.tenantId, assetId: asset.id, latitude: -27.59, longitude: -48.55 }));
        return;
      }
      if (req.url === "/api/v1/assets/asset-1/dispatch-references" && req.method === "POST") {
        let body = "";
        req.on("data", chunk => (body += chunk));
        req.on("end", () => {
          linkBodies.push(JSON.parse(body));
          res.statusCode = 201;
          res.end(JSON.stringify(reference));
        });
        return;
      }
      if (req.url === "/api/v1/assets/asset-1/dispatch-references" && req.method === "GET") {
        res.end(JSON.stringify([reference]));
        return;
      }
      if (req.url === "/homologation/events" && req.method === "POST") {
        let body = "";
        req.on("data", chunk => (body += chunk));
        req.on("end", () => {
          const event = JSON.parse(body || "{}");
          if (event.eventVersion === "999") {
            res.statusCode = 422;
            res.end(JSON.stringify({ code: "asset_event.unsupported_version" }));
            return;
          }
          const duplicate = seenEventIds.has(event.eventId);
          seenEventIds.add(event.eventId);
          res.end(JSON.stringify({ status: duplicate ? "duplicate" : alreadyProjected ? "ignored" : "processed", eventId: event.eventId, ...(!duplicate && alreadyProjected ? { reason: "stale_version" } : {}) }));
        });
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ code: "not_found" }));
    }, async baseUrl => {
      const report = await runInventoryExternalHomologation({
        assetMotorBaseUrl: baseUrl,
        dispatchBaseUrl: baseUrl,
        tenantA: "tenant-a",
        tenantB: "tenant-b",
        userId: "homologation-user",
        incidentReference: "INC-HML-001",
        timeoutMs: 1000,
      });

      expect(report.status).toBe("PASS");
      expect(report.checks.every((check: { status: string }) => check.status === "PASS")).toBe(true);
      expect(report.correlationIds.length).toBeGreaterThan(0);
      expect(report.checks.find((check: { name: string }) => check.name === "event-processed")).toMatchObject({ eventStatus: alreadyProjected ? "ignored" : "processed", ...(alreadyProjected ? { reason: "stale_version" } : {}) });
      expect(calls.some(call => call.tenant === "tenant-a")).toBe(true);
      expect(calls.some(call => call.tenant === "tenant-b")).toBe(true);
      expect(linkBodies).toEqual(Array(2).fill({
        referenceType: "occurrence", referenceId: "INC-HML-001", source: "dispatch",
        idempotencyKey: "tenant-a:occurrence:INC-HML-001",
      }));
    });
  });

  it("bloqueia 302 sem seguir URL não autorizada nem enviar token ao destino", async () => {
    const { runInventoryExternalHomologation } = await loadHarness();
    let divertedRequests = 0;

    await withServer((req, res) => {
      divertedRequests++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ items: [{ id: "asset-from-unapproved-host" }] }));
    }, async unapprovedUrl => {
      await withServer((_req, res) => {
        res.statusCode = 302;
        res.setHeader("Location", unapprovedUrl + "/api/v1/assets?query=PST");
        res.end();
      }, async approvedFixtureUrl => {
        const report = await runInventoryExternalHomologation({
          assetMotorBaseUrl: approvedFixtureUrl,
          dispatchBaseUrl: approvedFixtureUrl,
          tenantA: "tenant-a",
          tenantB: "tenant-b",
          userId: "homologation-user",
          incidentReference: "INC-HML-REDIRECT",
          authToken: "synthetic-secret",
          timeoutMs: 1000,
        });

        expect(report.status).toBe("FAIL");
        expect(report.checks[0]).toMatchObject({
          name: "asset-search", status: "FAIL", httpStatus: 302,
        });
        expect(divertedRequests).toBe(0);
      });
    });
  });

  it("reporta falha controlada quando o Motor fica indisponível sem travar o harness", async () => {
    const { runInventoryExternalHomologation } = await loadHarness();
    const report = await runInventoryExternalHomologation({
      assetMotorBaseUrl: "http://127.0.0.1:1",
      dispatchBaseUrl: "http://127.0.0.1:1",
      tenantA: "tenant-a",
      tenantB: "tenant-b",
      userId: "homologation-user",
      incidentReference: "INC-HML-002",
      timeoutMs: 100,
    });

    expect(report.status).toBe("FAIL");
    expect(report.checks.some((check: { name: string; status: string }) => check.name === "motor-unavailable" && check.status === "PASS")).toBe(true);
  });
});


it("rejeita respostas falsas e interrompe mutações após falhas comprovadas", () => {
  const output = execFileSync(process.execPath, ["--test", "--test-reporter=tap", "scripts/inventory-external-homologation.test.mjs"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" },
  });
  expect(output).toContain("# fail 0");
}, 20000);
