import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { createM15HomologationPool, createMysqlAssetInventoryConsumer } from "../../server/assetInventoryMysqlHomologation";

const url = process.env.DISPATCH_M15_HOMOLOGATION_MYSQL_URL ?? "";
if (process.env.NODE_ENV !== "test" || process.env.AXE_M15_MYSQL_TESTS !== "true" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Requires opted-in disposable loopback MySQL test database");
}
const first = createM15HomologationPool(url);
const second = createM15HomologationPool(url);
const a = createMysqlAssetInventoryConsumer(first);
const b = createMysqlAssetInventoryConsumer(second);
const fixture = {
  eventId: "fixture-event", eventType: "asset.updated", eventVersion: "1", tenantId: "fixture-a",
  assetId: "asset-1", assetVersion: 2, correlationId: "fixture-correlation", occurredAt: "2026-12-21T00:00:00Z", payload: {},
};
let passed = 0;
function pass(label: string) { passed++; console.log("PASS " + label); }
async function rows(sql: string) {
  const [result] = await first.query<RowDataPacket[]>(sql);
  return result;
}
async function count(table: string) {
  // Table names are fixed literals in this test, never supplied by events.
  return Number((await rows("SELECT COUNT(*) AS n FROM " + table))[0].n);
}

// Wrap only a real connection's commit. The SQL transaction and actual
// MySQL acknowledgements are untouched except at the deliberately lost ACK.
function faultPool(pool: Pool, afterCommit: boolean): Pool {
  return new Proxy(pool, {
    get(target, key) {
      if (key === "getConnection") return async () => {
        const connection = await target.getConnection();
        return new Proxy(connection, {
          get(real, member) {
            if (member === "commit") return async () => {
              if (afterCommit) await real.commit();
              throw new Error("synthetic lost acknowledgement");
            };
            const value = Reflect.get(real, member, real);
            return typeof value === "function" ? value.bind(real) : value;
          },
        }) as PoolConnection;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

try {
  const version = String((await rows("SELECT VERSION() AS value"))[0].value);
  assert.match(version, /^8\.4\./);
  assert.equal(Number((await rows("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()"))[0].n), 0);
  const ddl = (await readFile("docs/releases/sql/dispatch-m15-homologation.sql", "utf8"))
    .split("\n").filter(line => !line.trim().startsWith("--")).join("\n");
  for (const statement of ddl.split(";").map(x => x.trim()).filter(Boolean)) await first.query(statement);
  console.log("MySQL " + version + " (fresh isolated schema)");

  const simultaneous = await Promise.all(Array.from({length: 24}, (_, i) => (i % 2 ? a : b).consume(fixture)));
  assert.equal(simultaneous.filter(x => x.status === "processed").length, 1);
  assert.equal(simultaneous.filter(x => x.status === "duplicate").length, 23);
  assert.equal(await count("dispatch_m15_event_receipt"), 1);
  assert.equal(await count("dispatch_m15_projection"), 1);
  assert.equal(await count("dispatch_m15_delivery_audit"), 2);
  pass("24 concurrent deliveries across independent pools, one projection and primary audit");

  const later = { ...fixture, eventId: "fixture-later", assetVersion: 4 };
  const earlier = { ...fixture, eventId: "fixture-earlier", assetVersion: 3 };
  await Promise.all([a.consume(later), b.consume(earlier)]);
  assert.equal((await rows("SELECT asset_version FROM dispatch_m15_projection"))[0].asset_version, 4);
  assert.equal((await a.consume({ ...fixture, eventId: "late-old", assetVersion: 1 })).reason, "stale_version");
  pass("cross-connection monotonic per-asset ordering");

  await assert.rejects(b.consume({...fixture, payload:{different:true}}), {code:"asset_event.conflict"});
  assert.equal(await count("dispatch_m15_projection"), 1);
  pass("divergent event ID rejected without changing projection");
  assert.equal((await b.consume({...fixture, tenantId:"fixture-b"})).status, "processed");
  assert.equal(await count("dispatch_m15_projection"), 2);
  pass("same ID and asset isolated by tenant");
  assert.equal((await b.consume({...fixture, eventId:"unknown-type", eventType:"asset.future"})).status,"ignored");
  await assert.rejects(b.consume({...fixture, eventId:"unsupported", eventVersion:"9"}), {code:"asset_event.unsupported_version"});
  await assert.rejects(b.consume({...fixture, assetVersion:0}), {code:"asset_event.invalid"});
  assert.equal(await count("dispatch_m15_projection"), 2);
  pass("unknown, incompatible and malformed events have no projection");

  const loss = {...fixture, eventId:"lost-ack", assetVersion:5};
  const lostConsumer = createMysqlAssetInventoryConsumer(faultPool(first, true));
  await assert.rejects(lostConsumer.consume(loss), {code:"asset_event.reconciliation_required"});
  assert.equal((await b.consume(loss)).status,"duplicate");
  const lostAudits = await rows("SELECT JSON_UNQUOTE(JSON_EXTRACT(entry_json,'$.result')) AS result FROM dispatch_m15_delivery_audit WHERE JSON_UNQUOTE(JSON_EXTRACT(entry_json,'$.eventId'))='lost-ack'");
  assert.deepEqual(lostAudits.map(x => x.result).sort(), ["duplicate","processed"]);
  assert.equal((await rows("SELECT MAX(asset_version) AS n FROM dispatch_m15_projection"))[0].n, 5);
  pass("real COMMIT succeeded then ACK lost; another pool reconciles without replay");

  const rolled = {...fixture, eventId:"rollback", assetVersion:6};
  const rollbackConsumer = createMysqlAssetInventoryConsumer(faultPool(first, false));
  await assert.rejects(rollbackConsumer.consume(rolled), {code:"asset_event.reconciliation_required"});
  assert.equal((await rows("SELECT MAX(asset_version) AS n FROM dispatch_m15_projection"))[0].n, 5);
  assert.equal((await rows("SELECT COUNT(*) AS n FROM dispatch_m15_delivery_audit WHERE JSON_UNQUOTE(JSON_EXTRACT(entry_json,'$.eventId'))='rollback'"))[0].n, 0);
  assert.equal((await b.consume(rolled)).status,"processed");
  assert.equal((await b.consume(rolled)).status,"duplicate");
  pass("failed before COMMIT rolls back receipt, version and audit; replay applies once");

  const reopened = createM15HomologationPool(url);
  try {
    assert.equal((await createMysqlAssetInventoryConsumer(reopened).consume(rolled)).status,"duplicate");
    assert.equal((await createMysqlAssetInventoryConsumer(reopened).consume({...rolled,eventId:"reopened-old",assetVersion:5})).reason,"stale_version");
  } finally { await reopened.end(); }
  pass("new connection pool retains deduplication and watermark");
  assert.equal((await rows("SELECT COUNT(*) AS n FROM dispatch_m15_event_receipt WHERE result='reserved'"))[0].n,0);
  pass("no committed incomplete reservation");
  console.log("M15_MYSQL_PASS " + passed + "/9");
} finally {
  await Promise.all([first.end(), second.end()]);
}
