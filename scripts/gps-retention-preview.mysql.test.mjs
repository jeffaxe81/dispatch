import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildGpsRetentionPreview, buildUnscopedGpsLegacyInventory } from "./gps-retention-preview.mjs";

const labDb = "dispatch_f281_homologation";
const labUser = "f281_test";
const enabled = process.env.AXE_F281_MYSQL_TESTS === "true";

function settings(env) {
  if (env.CI !== "true" || env.NODE_ENV !== "test" ||
      env.AXE_RUNTIME_ENV !== "homologation" || env.AXE_F281_MYSQL_TESTS !== "true") {
    throw new Error("F281 requires explicit isolated CI opt-in.");
  }
  try {
    const url = new URL(env.AXE_F281_MYSQL_TEST_DATABASE_URL ?? "");
    const port = Number(url.port || 3306);
    if (url.protocol !== "mysql:" || url.hostname !== "127.0.0.1" ||
        url.pathname !== "/" + labDb || decodeURIComponent(url.username) !== labUser ||
        !url.password || url.search || url.hash || !Number.isInteger(port) ||
        port < 1 || port > 65535) throw new Error();
    return { host: url.hostname, port, user: labUser,
      password: decodeURIComponent(url.password), database: labDb, timezone: "Z",
      multipleStatements: false, connectTimeout: 10_000, dateStrings: true };
  } catch {
    throw new Error("F281 requires its dedicated loopback MySQL schema and user.");
  }
}

const labEnv = {
  CI: "true", NODE_ENV: "test", AXE_RUNTIME_ENV: "homologation",
  AXE_F281_MYSQL_TESTS: "true",
  AXE_F281_MYSQL_TEST_DATABASE_URL: "mysql://f281_test:fixture-only@127.0.0.1:3306/dispatch_f281_homologation",
};

test("F281 connection guard requires explicit isolated CI opt-in", () => {
  for (const key of ["CI", "NODE_ENV", "AXE_RUNTIME_ENV", "AXE_F281_MYSQL_TESTS"]) {
    assert.throws(() => settings({ ...labEnv, [key]: undefined }));
  }
  assert.equal(settings(labEnv).database, labDb);
  assert.equal(settings(labEnv).multipleStatements, false);
});

test("F281 connection guard rejects nonloopback, other schemas, root and ambiguous URL options", () => {
  for (const url of [
    "mysql://f281_test:fixture-only@example.invalid/dispatch_f281_homologation",
    "mysql://f281_test:fixture-only@127.0.0.1/production",
    "mysql://root:fixture-only@127.0.0.1/dispatch_f281_homologation",
    "mysql://f281_test:fixture-only@127.0.0.1/dispatch_f281_homologation?ssl=false",
    "mysql://f281_test:fixture-only@127.0.0.1/dispatch_f281_homologation#x",
    "mysql://f281_test@127.0.0.1/dispatch_f281_homologation",
  ]) assert.throws(() => settings({ ...labEnv, AXE_F281_MYSQL_TEST_DATABASE_URL: url }));
});

const cutoff = new Date("2026-01-02T00:00:00.001Z");
const old = "2026-01-02 00:00:00.000";
const edge = "2026-01-02 00:00:00.001";
const fresh = "2026-01-02 00:00:00.002";

test("F281 executes the actual preview on migrated MySQL 8.4 in a consistent read-only snapshot",
  { skip: !enabled, timeout: 120_000 }, async () => {
    const config = settings(process.env);
    // Dependencies are loaded only after the opt-in and endpoint guard.
    const { createConnection } = await import("mysql2/promise");
    const { drizzle } = await import("drizzle-orm/mysql2");
    const { migrate } = await import("drizzle-orm/mysql2/migrator");
    const writer = await createConnection(config);
    let reader;
    try {
      await writer.query("SET SESSION time_zone = '+00:00'");
      const [[context]] = await writer.query("SELECT DATABASE() AS db, VERSION() AS version, CURRENT_USER() AS account");
      const [[tables]] = await writer.execute(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?", [labDb],
      );
      assert.equal(context.db, labDb);
      assert.match(context.version, /^8\.4\./);
      assert.match(context.account, /^f281_test@/);
      assert.equal(Number(tables.n), 0, "Refusing migration of a nonempty schema");
      await migrate(drizzle({ client: writer }), { migrationsFolder: "drizzle" });

      // Only synthetic fixtures in this dedicated schema; no purge or policy TTL.
      const insert = async (sql, params) => (await writer.execute(sql, params))[0].insertId;
      const org = code => insert("INSERT INTO organizations (code,name) VALUES (?,?)", [code, code]);
      const a = await org("F281-A"), b = await org("F281-B"), c = await org("F281-C");
      const team = (code, tenant, watermark) => insert(
        "INSERT INTO teams (code,name,agency,organization_id,last_location_at) VALUES (?,?,?,?,?)",
        [code,code,"Synthetic fixture",tenant,watermark],
      );
      const moved = await team("F281-moved", a, fresh);
      const own = await team("F281-own", a, old);
      await team("F281-empty", a, null);
      const actor = await insert("INSERT INTO users (openId) VALUES (?)", ["F281-synthetic-actor"]);
      const ids = Array.from({length: 6}, () => randomUUID());
      const digest = "a".repeat(64);
      const point = (id, teamId, tenant, captured, received) => writer.execute(
        "INSERT INTO team_locations (team_id,user_id,capture_scope_org_id,capture_id,capture_payload_hash,latitude,longitude,captured_at,received_at) VALUES (?,?,?,?,?,?,?,?,?)",
        [teamId,actor,tenant,id,id === null ? null : digest,0,0,captured,received],
      );
      await point(ids[0],moved,a,old,old); await point(ids[1],moved,a,old,edge);
      await point(ids[2],own,a,edge,old); await point(null,own,a,old,old);
      await writer.execute("UPDATE teams SET organization_id=? WHERE id=?", [b,moved]);
      await point(ids[3],moved,b,old,old); await point(null,own,null,old,old);
      await point(ids[4],own,0,old,old); await point(ids[5],own,a,fresh,fresh);
      const sa = "b".repeat(64), sb = "c".repeat(64);
      for (const hash of [sa,sb]) await writer.execute(
        "INSERT INTO local_auth_sessions (session_hash,user_id,expires_at) VALUES (?,?,?)",
        [hash,actor,"2027-01-01 00:00:00"],
      );
      for (const [session,tenant,teamId,seq,id] of [
        [sa,a,moved,1,ids[0]], [sa,a,moved,5,ids[1]],
        [sa,a,own,1,ids[2]], [sb,a,own,1,ids[5]], [sa,b,moved,9,ids[3]],
      ]) await writer.execute(
        "INSERT INTO team_location_sequence_receipts (session_hash,organization_id,team_id,sequence_no,device_hash,capture_id,payload_hash) VALUES (?,?,?,?,?,?,?)",
        [session,tenant,teamId,seq,digest,id,digest],
      );

      const state = async connection => {
        const [history] = await connection.query("SELECT id,capture_scope_org_id,capture_id,captured_at,received_at FROM team_locations ORDER BY id");
        const [receipts] = await connection.query("SELECT session_hash,organization_id,team_id,sequence_no,capture_id,payload_hash FROM team_location_sequence_receipts ORDER BY session_hash,organization_id,team_id,sequence_no");
        const [map] = await connection.query("SELECT id,organization_id,last_location_at FROM teams ORDER BY id");
        return { history,receipts,map };
      };
      const before = await state(writer);
      reader = await createConnection(config);
      await reader.query("SET SESSION time_zone = '+00:00'");
      await reader.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await reader.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      const execute = async query => {
        const [[row]] = await reader.execute(query.sql,query.params);
        // MySQL represents SUM as DECIMAL text; validate and normalize only
        // these small synthetic counts, never expose identifiers or coordinates.
        return Object.fromEntries(Object.entries(row).map(([key,value]) => {
          const n = Number(value);
          assert.ok(value !== null && Number.isSafeInteger(n) && n >= 0);
          return [key,n];
        }));
      };
      const expectedA = {total:5,older:2,older_with_capture_identity:1,older_without_capture_identity:1};
      const pA = buildGpsRetentionPreview(a,cutoff), pB = buildGpsRetentionPreview(b,cutoff), pC = buildGpsRetentionPreview(c,cutoff);
      assert.deepEqual(await execute(pA.points),expectedA);
      assert.deepEqual(await execute(pB.points),{total:1,older:1,older_with_capture_identity:1,older_without_capture_identity:0});
      assert.deepEqual(await execute(pC.points),{total:0,older:0,older_with_capture_identity:0,older_without_capture_identity:0});
      assert.equal((await execute(buildGpsRetentionPreview(a,new Date("2026-01-02T00:00:00.000Z")).points)).older,0);
      assert.deepEqual(await execute(pA.receipts),{receipts:4,streams:3});
      assert.deepEqual(await execute(pB.receipts),{receipts:1,streams:1});
      assert.deepEqual(await execute(pC.receipts),{receipts:0,streams:0});
      assert.deepEqual(await execute(pA.map),{teams:2,teams_with_watermark:1});
      assert.deepEqual(await execute(pB.map),{teams:1,teams_with_watermark:1});
      assert.deepEqual(await execute(pC.map),{teams:0,teams_with_watermark:0});
      const legacy = buildUnscopedGpsLegacyInventory(cutoff);
      const legacyExpected = {total:2,null_scope:1,zero_scope:1,older:2,complete_capture_identity:1,incomplete_capture_identity:1};
      assert.deepEqual(await execute(legacy),legacyExpected);
      assert.equal((await execute(buildUnscopedGpsLegacyInventory(new Date("2026-01-02T00:00:00.000Z")))).older,0);
      // The server, not merely a convention, must refuse even a no-op update.
      await assert.rejects(reader.execute("UPDATE teams SET last_location_at=last_location_at WHERE id=?", [moved]),
        error => error?.code === "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION");
      assert.deepEqual(await state(reader),before);
      await reader.commit();
      assert.deepEqual(await state(writer),before);

      // Concurrent fixture insertion is invisible to the consistent preview
      // until the reader ends the snapshot. No production write or deletion.
      await reader.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      assert.deepEqual(await execute(pA.points),expectedA);
      assert.deepEqual(await execute(legacy),legacyExpected);
      await point(randomUUID(),own,a,old,old);
      assert.deepEqual(await execute(pA.points),expectedA);
      await reader.commit();
      assert.deepEqual(await execute(pA.points),{total:6,older:3,older_with_capture_identity:2,older_without_capture_identity:1});
      const after = await state(writer);
      assert.deepEqual(after.receipts,before.receipts);
      assert.deepEqual(after.map,before.map);
      assert.deepEqual(await execute(legacy),legacyExpected);
      assert.deepEqual(after.history.slice(0,before.history.length),before.history);

      // A new unscoped synthetic record cannot appear within an open snapshot,
      // nor alter any tenant-specific inventory after commit.
      await reader.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      assert.deepEqual(await execute(legacy),legacyExpected);
      await point(null,moved,null,old,edge);
      assert.deepEqual(await execute(legacy),legacyExpected);
      await reader.commit();
      assert.deepEqual(await execute(legacy),{...legacyExpected,total:3,null_scope:2,incomplete_capture_identity:2});
      assert.deepEqual(await execute(pA.points),{total:6,older:3,older_with_capture_identity:2,older_without_capture_identity:1});
      assert.deepEqual(await execute(pB.points),{total:1,older:1,older_with_capture_identity:1,older_without_capture_identity:0});
      const final = await state(writer);
      assert.deepEqual(final.receipts,before.receipts);
      assert.deepEqual(final.map,before.map);
      assert.deepEqual(final.history.slice(0,before.history.length),before.history);
      console.log("AXD_F281_MYSQL_PREVIEW_PASS");
    } finally {
      await reader?.end();
      await writer.end();
    }
  });
