// Run explicitly against a local, built checkout of the Motor. No remote endpoints,
// databases, deployment credentials, or test doubles for either HTTP contract.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createAssetInventoryClient } from "../server/assetInventoryClient.ts";
import { parseAssetInventoryCredentials } from "../server/assetInventoryCredentials.ts";

test("Dispatch real REST client against Motor Fastify and standalone auth", { timeout: 15000 }, async t => {
  assert.ok(process.env.AXE_MOTOR_CHECKOUT, "Set AXE_MOTOR_CHECKOUT to the built local Motor checkout");
  const moduleAt = relative => import(pathToFileURL(resolve(process.env.AXE_MOTOR_CHECKOUT, "dist", relative)).href);
  const { buildAssetApp } = await moduleAt("http/app.js");
  const { InMemoryAssetRepository } = await moduleAt("adapters/inMemoryAssetRepository.js");
  const { parseServiceConfig } = await moduleAt("runtime/serviceConfig.js");
  const { resolveStandaloneContext } = await moduleAt("runtime/serviceContext.js");
  const token = () => randomBytes(32).toString("base64url");
  const a = token(), b = token(), read = token();
  const digest = secret => createHash("sha256").update(secret).digest("hex");
  const serviceConfig = parseServiceConfig({
    DATABASE_URL: "postgres://unused@127.0.0.1/unused",
    INVENTORY_CLIENTS_JSON: JSON.stringify([
      { tokenSha256: digest(a), tenantId: "22", userId: "dispatch-service-22", permissions: ["assets:read", "assets:write"] },
      { tokenSha256: digest(b), tenantId: "23", userId: "dispatch-service-23", permissions: ["assets:read", "assets:write"] },
      { tokenSha256: digest(read), tenantId: "22", userId: "dispatch-reader-22", permissions: ["assets:read"] },
    ]),
  });
  const app = buildAssetApp({ repository: new InMemoryAssetRepository(), resolveContext: request => resolveStandaloneContext(serviceConfig, request) });
  try {
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = createAssetInventoryClient({ baseUrl, credentials: parseAssetInventoryCredentials(JSON.stringify([{tenantId:"22",token:a},{tenantId:"23",token:b}])) });
    const identity = { tenantId: "22", userId: "94", correlationId: "corr-dispatch-motor-contract" };
    const other = { ...identity, tenantId: "23" };
    async function raw(secret, path, method = "GET", body) {
      const response = await fetch(baseUrl + path, {
        method, headers: { authorization: "Bearer " + secret, ...(body ? {"content-type": "application/json"} : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.ok(response.ok, "fixture setup or observation failed: HTTP " + response.status);
      return response.json();
    }
    const registration = {code:"CONTRACT-1", name:"Synthetic sensor",assetType:"sensor",status:"active",technicalData:{}};
    const first = await raw(a, "/api/v1/assets", "POST", registration);
    const second = await raw(b, "/api/v1/assets", "POST", registration);
    const path = "/api/v1/assets/" + first.id;
    await raw(a, path + "/location", "PUT", {latitude:0,longitude:0,source:"contract-fixture"});
    const search = await client.search(identity, {query:"CONTRACT-1",page:1,pageSize:10});
    assert.equal(search.items.length,1);
    assert.equal(search.items[0].id,first.id);
    assert.equal((await client.search(other,{query:"CONTRACT-1",page:1,pageSize:10})).items[0].id,second.id);
    assert.equal((await client.getById(identity, first.id)).id,first.id);
    assert.deepEqual(await client.getLocation(identity, first.id),{tenantId:"22",assetId:first.id,latitude:0,longitude:0,source:"contract-fixture"});
    await assert.rejects(client.getById(other,first.id),{status:404});
    t.diagnostic("PASS: real HTTP search, detail, geography, separate tenant credentials and cross-tenant denial");

    const link = {referenceType:"occurrence", referenceId:"OCC-1", idempotencyKey:"22:occurrence:OCC-1"};
    const wrong = createAssetInventoryClient({baseUrl, credentials:new Map([["22",b]])});
    await assert.rejects(wrong.linkDispatchReference(identity,second.id,link),{status:403,code:"asset_inventory.unavailable"});
    assert.deepEqual(await raw(b,"/api/v1/assets/"+second.id+"/dispatch-references"),[]);
    const reader = createAssetInventoryClient({baseUrl,credentials:new Map([["22",read]])});
    await assert.rejects(reader.linkDispatchReference(identity,first.id,link),{status:403});
    const ack = await client.linkDispatchReference(identity,first.id,link);
    assert.equal((await client.linkDispatchReference(identity,first.id,link)).id,ack.id);
    const rows = await raw(a,path+"/dispatch-references");
    assert.equal(rows.length,1);
    assert.equal(rows[0].createdBy,"dispatch-service-22");
    assert.equal(rows[0].correlationId,identity.correlationId);
    await assert.rejects(client.search({...identity,tenantId:"24"}),{code:"asset_inventory.unavailable"});
    const anonymous = await fetch(baseUrl+"/api/v1/assets",{headers:{"x-tenant-id":"22","x-user-id":"94"}});
    assert.equal(anonymous.status,401);
    t.diagnostic("PASS: wrong tenant mapping blocked before mutation, read-only denial, idempotent replay, machine attribution, missing credential and legacy unauthenticated request denied");
  } finally { await app.close(); }
});
