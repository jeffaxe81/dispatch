import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as preview from "./gps-retention-preview.mjs";
const { buildGpsRetentionPreview, buildUnscopedGpsLegacyInventory } = preview;

const cutoff = new Date("2026-01-02T00:00:00.001Z");
const older = "2026-01-02 00:00:00.000";
const boundary = "2026-01-02 00:00:00.001";
const recent = "2026-01-02 00:00:00.002";

function fixture(fn) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE team_locations (
        id INTEGER PRIMARY KEY, team_id INTEGER, user_id INTEGER,
        capture_scope_org_id INTEGER, capture_id TEXT, capture_payload_hash TEXT,
        captured_at TEXT NOT NULL, received_at TEXT NOT NULL
      );
      CREATE TABLE team_location_sequence_receipts (
        session_hash TEXT NOT NULL, organization_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL, sequence_no INTEGER NOT NULL,
        device_hash TEXT NOT NULL, capture_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
        PRIMARY KEY (session_hash, organization_id, team_id, sequence_no)
      );
      CREATE TABLE teams (id INTEGER PRIMARY KEY, organization_id INTEGER, last_location_at TEXT);
      INSERT INTO teams VALUES (1, 20, '${recent}'), (2, 10, '${older}'), (3, 10, NULL);
    `);
    const insert = db.prepare("INSERT INTO team_locations VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const row of [
      [1,1,1,10,"uuid-a","digest-a",older,older], // transferred team
      [2,1,1,10,"uuid-b","digest-b",older,boundary],
      [3,2,1,10,"uuid-c","digest-c",boundary,older],
      [4,2,1,10,null,null,older,older], // inconsistent legacy metadata
      [5,1,1,20,"uuid-d","digest-d",older,older],
      [6,2,1,null,null,null,older,older],
      [7,2,1,0,"uuid-e","digest-e",older,older],
      [8,2,1,10,"uuid-f","digest-f",recent,recent],
    ]) insert.run(...row);
    const receipt = db.prepare("INSERT INTO team_location_sequence_receipts VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const row of [
      ["session-a",10,1,1,"device-a","uuid-a","digest-a"],
      ["session-a",10,1,5,"device-a","uuid-b","digest-b"],
      ["session-a",10,2,1,"device-a","uuid-z","digest-z"],
      ["session-b",10,1,1,"device-b","uuid-f","digest-f"],
      ["session-a",20,1,9,"device-a","uuid-d","digest-d"],
    ]) receipt.run(...row);
    db.exec("PRAGMA query_only = ON");
    const execute = query => ({ ...db.prepare(query.sql).get(...query.params) });
    fn(execute, db);
  } finally {
    db.close();
  }
}

test("uses historical capture organization, never current team ownership", () => {
  fixture(execute => {
    const a = buildGpsRetentionPreview(10, cutoff);
    const b = buildGpsRetentionPreview(20, cutoff);
    assert.deepEqual(execute(a.points), { total: 5, older: 2, older_with_capture_identity: 1, older_without_capture_identity: 1 });
    assert.deepEqual(execute(b.points), { total: 1, older: 1, older_with_capture_identity: 1, older_without_capture_identity: 0 });
  });
});

test("requires both timestamps strictly older than explicit cutoff at millisecond precision", () => {
  fixture(execute => {
    const report = execute(buildGpsRetentionPreview(10, cutoff).points);
    assert.equal(report.older, 2);
    assert.equal(execute(buildGpsRetentionPreview(10, new Date("2026-01-02T00:00:00.000Z")).points).older, 0);
  });
});

test("preserves receipts and counts distinct watermark streams by session and team", () => {
  fixture(execute => {
    const a = buildGpsRetentionPreview(10, cutoff);
    assert.deepEqual(execute(a.receipts), { receipts: 4, streams: 3 });
    assert.deepEqual(execute(buildGpsRetentionPreview(20, cutoff).receipts), { receipts: 1, streams: 1 });
  });
});

test("counts current map watermarks separately from historical tenant capture scope", () => {
  fixture(execute => {
    assert.deepEqual(execute(buildGpsRetentionPreview(10, cutoff).map), { teams: 2, teams_with_watermark: 1 });
    assert.deepEqual(execute(buildGpsRetentionPreview(20, cutoff).map), { teams: 1, teams_with_watermark: 1 });
  });
});

test("empty tenant returns zero counts and not the unscoped legacy rows", () => {
  fixture(execute => {
    const preview = buildGpsRetentionPreview(30, cutoff);
    assert.deepEqual(execute(preview.points), { total: 0, older: 0, older_with_capture_identity: 0, older_without_capture_identity: 0 });
    assert.deepEqual(execute(preview.receipts), { receipts: 0, streams: 0 });
    assert.deepEqual(execute(preview.map), { teams: 0, teams_with_watermark: 0 });
  });
});

test("rejects missing, global, malformed and out-of-range tenant and invalid or implicit cutoff", () => {
  for (const tenant of [undefined, null, 0, -1, 1.5, "10", "10 OR 1=1", 2147483648]) {
    assert.throws(() => buildGpsRetentionPreview(tenant, cutoff));
  }
  for (const date of [undefined, null, "2026-01-02", new Date(NaN), new Date("1900-01-01"), new Date("2100-01-01")]) {
    assert.throws(() => buildGpsRetentionPreview(10, date));
  }
});

test("all statements execute on a read-only database and report only aggregate counts", () => {
  fixture((execute, db) => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM team_locations").get().n;
    const preview = buildGpsRetentionPreview(10, cutoff);
    assert.deepEqual(Object.keys(preview).sort(), ["map", "points", "receipts"]);
    for (const query of Object.values(preview)) {
      assert.ok(Object.values(execute(query)).every(n => Number.isSafeInteger(n) && n >= 0));
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM team_locations").get().n, before);
    assert.equal(db.prepare("SELECT MAX(sequence_no) AS seq FROM team_location_sequence_receipts").get().seq, 9);
    assert.equal(db.prepare("SELECT last_location_at FROM teams WHERE id=1").get().last_location_at, recent);
  });
});

test("legacy inventory counts NULL and zero independently without assigning current team ownership", () => {
  fixture(execute => {
    const query = buildUnscopedGpsLegacyInventory(cutoff);
    assert.deepEqual(execute(query), {
      total: 2, null_scope: 1, zero_scope: 1, older: 2,
      complete_capture_identity: 1, incomplete_capture_identity: 1,
    });
    assert.equal(execute(buildUnscopedGpsLegacyInventory(new Date("2026-01-02T00:00:00.000Z"))).older, 0);
    assert.match(query.sql, /WHERE capture_scope_org_id IS NULL OR capture_scope_org_id = 0/);
    assert.doesNotMatch(query.sql, /JOIN|latitude|longitude|GROUP BY/i);
    assert.ok(!Object.keys(buildGpsRetentionPreview(10, cutoff)).includes("legacy"));
  });
});

test("legacy inventory requires explicit valid cutoff and reports aggregates on an empty snapshot", () => {
  for (const date of [undefined, null, "2026-01-02", new Date(NaN), new Date("1900-01-01"), new Date("2100-01-01")]) {
    assert.throws(() => buildUnscopedGpsLegacyInventory(date));
  }
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE team_locations (capture_scope_org_id INTEGER, capture_id TEXT, capture_payload_hash TEXT, captured_at TEXT, received_at TEXT); PRAGMA query_only = ON");
    const { sql, params } = buildUnscopedGpsLegacyInventory(cutoff);
    assert.deepEqual({ ...db.prepare(sql).get(...params) }, {
      total: 0, null_scope: 0, zero_scope: 0, older: 0,
      complete_capture_identity: 0, incomplete_capture_identity: 0,
    });
  } finally { db.close(); }
});
