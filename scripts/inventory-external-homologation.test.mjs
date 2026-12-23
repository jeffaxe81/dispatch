import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { runInventoryExternalHomologation } from "./inventory-external-homologation.mjs";

process.env.NODE_ENV = "test";

async function fixture(fault, runner = runInventoryExternalHomologation) {
  const tenantA = fault === "long-ids" ? "a".repeat(128) : "tenant-a";
  const asset = { id: fault === "long-ids" ? "x".repeat(128) : "asset-1",
    tenantId: tenantA, code: "PST-1", name: "Poste", assetType: "poste", status: "ativo", version: 7 };
  const expected = { referenceType: "occurrence", referenceId: "INC-HML-1", source: "dispatch",
    idempotencyKey: `${tenantA}:occurrence:INC-HML-1` };
  const receipt = { id: "ref-1", tenantId: tenantA, assetId: asset.id, ...expected };
  const bodies = [], events = [], calls = [];
  const reply = (res, status, value) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(value));
  };
  const server = createServer(async (req, res) => {
    calls.push([req.method, req.url, req.headers["x-tenant-id"]]);
    const p = "/api/v1/assets/" + asset.id;
    if (req.url?.startsWith("/api/v1/assets?")) {
      let items = [asset];
      if (fault === "foreign-search") items = [asset, { ...asset, id: "foreign", tenantId: "tenant-b" }];
      if (fault === "dot-id") items = [{ ...asset, id: ".." }];
      return reply(res, 200, { items, page: 1, pageSize: 10, total: items.length, totalPages: 1 });
    }
    if (req.url === p && req.headers["x-tenant-id"] === "tenant-b") {
      if (fault === "leaked-tenant") return reply(res, 200, asset);
      if (fault === "unauthenticated") return reply(res, 401, { code: "unauthorized" });
      if (fault === "proxy-notfound") return reply(res, 404, { code: "not_found" });
      return reply(res, 404, { envelopeVersion: "1",
        correlationId: fault === "denial-wrong-correlation" ? "different" : req.headers["x-correlation-id"],
        error: { code: "asset.not_found", message: fault === "denial-unsafe-message" ? "Unexpected asset metadata" : "Asset not found", retryable: false },
        ...(fault === "denial-with-data" ? { asset } : {}) });
    }
    if (req.url === p) return reply(res, 200, { ...asset,
      ...(fault === "foreign-detail" ? { tenantId: "tenant-b" } : {}),
      ...(fault === "bad-version" ? { version: "7" } : {}) });
    if (req.url === p + "/location") return reply(res, 200, { tenantId: tenantA,
      assetId: fault === "foreign-location" ? "other" : asset.id,
      latitude: fault === "out-of-bounds" ? 91 : 1, longitude: 2 });
    if (req.url === p + "/dispatch-references" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const value = JSON.parse(body);
      bodies.push(value);
      // Mirrors Motor's strict referenceId contract. Wrong fields fail 400.
      if (JSON.stringify(value) !== JSON.stringify(expected)) return reply(res, 400, { error: "strict_contract" });
      if (fault === "link-ambiguous") return reply(res, 503, {});
      if (fault === "link-mismatch") return reply(res, 201, { ...receipt, referenceId: "different" });
      return reply(res, 201, { ...receipt, ...(fault === "reference-replay" && bodies.length > 1 ? { id: "ref-2" } : {}) });
    }
    if (req.url === p + "/dispatch-references" && req.method === "GET") {
      return reply(res, 200, fault === "readback-duplicate" ? [receipt, receipt] : [receipt]);
    }
    if (req.url === "/homologation/events") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const value = JSON.parse(body);
      events.push(value);
      if (value.eventVersion === "999") return reply(res, fault === "wrong-unsupported-http" ? 500 : 422, { code: "asset_event.unsupported_version" });
      if (fault === "event-ack-loss") return reply(res, 503, {});
      if (fault === "wrong-event-id") return reply(res, 200, { status: "processed", eventId: "different" });
      const duplicate = events.filter(e => e.eventId === value.eventId).length > 1;
      return reply(res, 200, { status: duplicate ? "duplicate" : "processed", eventId: value.eventId });
    }
    return reply(res, 404, {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    const report = await runner({ assetMotorBaseUrl: url, dispatchBaseUrl: url, tenantA,
      tenantB: "tenant-b", userId: "fixture-user", incidentReference: "INC-HML-1",
      timeoutMs: 1000 });
    return { report, bodies, events, calls, expected };
  } finally {
    server.close();
    await once(server, "close");
  }
}

for (const name of ["valid", "long-ids"]) {
  test(name + ": strict contract, verified link/readback and bounded event IDs", async () => {
    const { report, bodies, events, expected, calls } = await fixture(name);
    assert.equal(report.status, "PASS");
    assert.deepEqual(bodies, [expected, expected]);
    assert.equal(events.length, 3);
    assert.equal(events[0].eventId, events[1].eventId);
    assert.ok(events.every(e => e.eventId.length <= 300));
    assert.equal(events[0].assetVersion, 7);
    assert.ok(calls.findIndex(c => c[2] === "tenant-b") < calls.findIndex(c => c[0] === "POST"));
  });
}

for (const [fault, check] of [
  ["foreign-search","asset-search"], ["dot-id","asset-search"], ["foreign-detail","asset-detail"],
  ["bad-version","asset-detail"], ["foreign-location","asset-location"], ["out-of-bounds","asset-location"],
  ["leaked-tenant","tenant-isolation"], ["unauthenticated","tenant-isolation"],
  ["proxy-notfound","tenant-isolation"], ["denial-with-data","tenant-isolation"],
  ["denial-wrong-correlation","tenant-isolation"], ["denial-unsafe-message","tenant-isolation"],
]) {
  test(fault + ": fail closed before any mutation", async () => {
    const { report, bodies, events, calls } = await fixture(fault);
    assert.equal(report.status, "FAIL");
    assert.equal(report.checks.at(-1).name, check);
    assert.equal(report.checks.at(-1).status, "FAIL");
    assert.equal(bodies.length, 0);
    assert.equal(events.length, 0);
    assert.ok(calls.every(c => c[0] === "GET"));
  });
}

for (const [fault, check, linkCount, eventCount] of [
  ["link-ambiguous","dispatch-reference-link",1,0], ["link-mismatch","dispatch-reference-link",1,0],
  ["reference-replay","dispatch-reference-replay",2,0], ["readback-duplicate","dispatch-reference-readback",2,0],
  ["event-ack-loss","event-processed",2,1], ["wrong-event-id","event-processed",2,1],
  ["wrong-unsupported-http","event-unsupported-version-fail-closed",2,3],
]) {
  test(fault + ": never continue after ambiguous or mismatched acknowledgement", async () => {
    const { report, bodies, events } = await fixture(fault);
    assert.equal(report.status, "FAIL");
    assert.equal(report.checks.at(-1).name, check);
    assert.equal(bodies.length, linkCount);
    assert.equal(events.length, eventCount);
  });
}
