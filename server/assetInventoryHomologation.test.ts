import express from "express";
import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";

import { registerAssetInventoryHomologationRoutes } from "./assetInventoryHomologation";

async function withApp(register: (app: express.Express) => void, fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  register(app);
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  try { await fn(`http://127.0.0.1:${address.port}`); }
  finally { server.close(); await once(server, "close"); }
}

const event = {
  eventId: "hml:event-1", eventType: "asset.updated", eventVersion: "1", tenantId: "tenant-a",
  assetId: "asset-1", assetVersion: 2, correlationId: "corr-hml-1",
  occurredAt: "2026-09-12T22:55:00.000Z", payload: { code: "PST-001", status: "ativo" },
};

describe("asset inventory homologation adapter", () => {
  it("processa e deduplica o mesmo envelope com Bearer compatível com o harness", async () => {
    await withApp(app => registerAssetInventoryHomologationRoutes(app, { enabled: true, isProduction: false, apiKey: "hml-secret" }), async baseUrl => {
      const send = () => fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify(event) });
      const first = await send(); expect(first.status).toBe(200); expect(await first.json()).toMatchObject({ status: "processed", eventId: event.eventId });
      const replay = await send(); expect(replay.status).toBe(200); expect(await replay.json()).toMatchObject({ status: "duplicate", eventId: event.eventId });
    });
  });

  it("nunca registra o endpoint em produção, mesmo com flag habilitada", async () => {
    await withApp(app => registerAssetInventoryHomologationRoutes(app, { enabled: true, isProduction: true, apiKey: "hml-secret" }), async baseUrl => {
      const response = await fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify(event) });
      expect(response.status).toBe(404);
    });
  });

  it("rejeita chave ausente e versão incompatível sem projetar estado", async () => {
    const projections: unknown[] = [];
    await withApp(app => registerAssetInventoryHomologationRoutes(app, { enabled: true, isProduction: false, apiKey: "hml-secret", upsertProjection: p => { projections.push(p); } }), async baseUrl => {
      const unauthorized = await fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
      expect(unauthorized.status).toBe(401);
      const unsupported = await fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify({ ...event, eventId: "hml:event-999", eventVersion: "999" }) });
      expect(unsupported.status).toBe(422); expect(await unsupported.json()).toMatchObject({ code: "asset_event.unsupported_version" });
      expect(projections).toHaveLength(0);
    });
  });
});


describe("concurrent HTTP inventory deliveries (F01)", () => {
  it("responds to overlapping deliveries with one processed result and one duplicate", async () => {
    let projectionCount = 0;
    let received = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>(resolve => { release = resolve; });
    await withApp(app => {
      app.use("/homologation/events", (_req, _res, next) => {
        received++;
        next();
        if (received === 2) release();
      });
      registerAssetInventoryHomologationRoutes(app, {
        enabled: true, isProduction: false, apiKey: "hml-secret",
        upsertProjection: async () => {
          projectionCount++;
          await bothArrived;
        },
      });
    }, async baseUrl => {
      const send = () => fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify(event) });
      const responses = await Promise.all([send(), send()]);
      expect(responses.map(r => r.status)).toEqual([200, 200]);
      const results = await Promise.all(responses.map(r => r.json()));
      expect(results.map(r => r.status).sort()).toEqual(["duplicate", "processed"]);
      expect(projectionCount).toBe(1);
    });
  });
});


describe("HTTP inventory audit recovery (F02)", () => {
  it("returns 500 before the primary audit succeeds and repairs it on explicit resend", async () => {
    const projections: unknown[] = [];
    const audits: string[] = [];
    let failPrimary = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await withApp(app => registerAssetInventoryHomologationRoutes(app, {
        enabled: true, isProduction: false, apiKey: "hml-secret",
        upsertProjection: p => { projections.push(p); },
        audit: entry => {
          audits.push(entry.result);
          if (entry.result === "processed" && failPrimary) {
            failPrimary = false;
            throw new Error("fixture audit unavailable");
          }
        },
      }), async baseUrl => {
        const send = () => fetch(`${baseUrl}/homologation/events`, {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify(event),
        });
        const failure = await send();
        expect(failure.status).toBe(500);
        expect(await failure.json()).toEqual({ code: "asset_event.internal_error" });
        const recovered = await send();
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toMatchObject({ status: "processed", eventId: event.eventId });
        const duplicate = await send();
        expect(duplicate.status).toBe(200);
        expect(await duplicate.json()).toMatchObject({ status: "duplicate", eventId: event.eventId });
        expect(projections).toHaveLength(1);
        expect(audits).toEqual(["processed", "processed", "duplicate"]);
      });
    } finally { log.mockRestore(); }
  });
});


describe("HTTP event validation and ordering (F03–F05)", () => {
  it("rejects invalid input, conflicting event IDs, and ignores late versions with explicit reason", async () => {
    const upsertProjection = vi.fn();
    await withApp(app => registerAssetInventoryHomologationRoutes(app, {
      enabled: true, isProduction: false, apiKey: "hml-secret", upsertProjection,
    }), async baseUrl => {
      const send = (body: unknown) => fetch(`${baseUrl}/homologation/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer hml-secret" }, body: JSON.stringify(body) });
      const invalid = await send({ ...event, occurredAt: "invalid", payload: [] });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ code: "asset_event.invalid" });
      const accepted = await send(event);
      expect(accepted.status).toBe(200);
      const conflict = await send({ ...event, assetVersion: 3 });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toEqual({ code: "asset_event.conflict" });
      const late = await send({ ...event, eventId: "hml:older-event", assetVersion: 1 });
      expect(late.status).toBe(200);
      expect(await late.json()).toMatchObject({ status: "ignored", reason: "stale_version" });
      expect(upsertProjection).toHaveBeenCalledTimes(1);
    });
  });

  it("requires durable path when explicitly configured by runtime, but never opens it in production", () => {
    const lab = express();
    expect(() => registerAssetInventoryHomologationRoutes(lab, { enabled: true, isProduction: false, apiKey: "hml-secret", statePath: "" })).toThrow("absolute");
    expect(registerAssetInventoryHomologationRoutes(express(), { enabled: true, isProduction: true, apiKey: "hml-secret", statePath: "" })).toBe(false);
  });
});


describe("M15 shared MySQL configuration", () => {
  it("rejects overlapping persistence modes and arbitrary database URLs without connecting", () => {
    const options = { enabled: true, isProduction: false, apiKey: "hml-secret" };
    expect(() => registerAssetInventoryHomologationRoutes(express(), {
      ...options, statePath: "/tmp/ledger.sqlite", mysqlUrl: "mysql://example/invalid",
    })).toThrow("cannot be combined");
    expect(() => registerAssetInventoryHomologationRoutes(express(), {
      ...options, mysqlUrl: "mysql://example/invalid",
    })).toThrow("dedicated Dispatch homologation");
    expect(registerAssetInventoryHomologationRoutes(express(), {
      ...options, isProduction: true, mysqlUrl: "mysql://example/invalid",
    })).toBe(false);
  });
});
