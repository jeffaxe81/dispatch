import assert from "node:assert/strict";
import mysql from "mysql2/promise";
const mode=process.argv[2];
assert.ok(mode==="baseline" || mode==="candidate");
assert.ok(process.env.DATABASE_URL?.startsWith("mysql://"));
const db=await mysql.createConnection(process.env.DATABASE_URL);
try {
  const [[v]]=await db.query("SELECT VERSION() AS version");
  assert.match(v.version,/^8\.4\./);
  const [m]=await db.query("SELECT created_at FROM __drizzle_migrations ORDER BY created_at");
  const j=JSON.parse(await (await import("node:fs/promises")).readFile(new URL(mode==="baseline"?"./lote1-main-journal.json":"../../drizzle/meta/_journal.json",import.meta.url),"utf8"));
  assert.deepEqual(m.map(x=>Number(x.created_at)),j.entries.map(e=>e.when));
  const [cols]=await db.query("SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('incidents','incident_assignments','incident_transition_command_receipts')");
  const keys=new Set(cols.map(x=>x.TABLE_NAME+"."+x.COLUMN_NAME));
  assert.ok(keys.has("incident_assignments.claimed_by_user_id"));
  for(const key of ["incidents.responsible_agent_id","incidents.ownership_claim_required","incident_transition_command_receipts.command_id"])
    assert.equal(keys.has(key),mode==="candidate",key);
  console.log("LOTE1_MYSQL_MIGRATION_"+mode.toUpperCase()+"_PASS");
} finally { await db.end(); }
