import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";

const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
const main = JSON.parse(read("./lote1-main-journal.json"));
const candidate = JSON.parse(read("../../drizzle/meta/_journal.json"));
const extra = [
  "0039_incident_responsible_agent",
  "0040_incident_explicit_ownership",
  "0041_incident_transition_command_receipts",
  "0042_reconcile_assignment_claim_ownership",
];

test("main journal remains an immutable prefix", () => {
  assert.deepEqual(candidate.entries.slice(0, main.entries.length), main.entries);
});

test("append only, unique tags and strictly increasing times", () => {
  assert.deepEqual(candidate.entries.slice(main.entries.length).map(e => e.tag), extra);
  const tags = new Set();
  for (const [i, e] of candidate.entries.entries()) {
    assert.equal(e.idx, i);
    assert.ok(!tags.has(e.tag));
    tags.add(e.tag);
    assert.ok(existsSync(new URL("../../drizzle/" + e.tag + ".sql", import.meta.url)));
    if (i) assert.ok(e.when > candidate.entries[i - 1].when);
  }
});

test("new operations are additive, non-destructive, and eligible after the deployed main cursor", () => {
  const later = candidate.entries.filter(e => e.when > main.entries.at(-1).when);
  assert.deepEqual(later.map(e => e.tag), extra);
  for (const e of later) {
    const sql = read("../../drizzle/" + e.tag + ".sql");
    assert.doesNotMatch(sql, /\b(?:DROP|TRUNCATE|DELETE\s+FROM)\b/i);
  }
});
