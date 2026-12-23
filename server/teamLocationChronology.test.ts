import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import { teamLocationAdvancePredicate } from "./dbLegacy";

describe("R055: monotonic GPS latest-position snapshot", () => {
  it("compiles an atomic tenant-team update guard for a newer timestamp", () => {
    const capturedAt = new Date("2026-11-07T12:34:56.321Z");
    const condition = teamLocationAdvancePredicate(42, capturedAt);
    expect(condition).toBeDefined();
    const query = new MySqlDialect().sqlToQuery(condition!);

    // MySQL rechecks this condition under the row lock even when two
    // reports arrive concurrently; delayed or equal-time reports cannot win.
    expect(query.sql).toMatch(/teams.*id.*= \?/i);
    expect(query.sql).toMatch(/last_location_at.*is null/i);
    expect(query.sql).toMatch(/last_location_at.*< \?/i);
    expect(query.sql).toMatch(/\bor\b/i);
    expect(query.params).toHaveLength(2);
    expect(query.params[0]).toBe(42);
    const next = teamLocationAdvancePredicate(42, new Date(capturedAt.getTime() + 1));
    expect(new MySqlDialect().sqlToQuery(next!).params[1]).not.toEqual(query.params[1]);
  });

  it("uses the timestamp condition in the real team snapshot update", () => {
    const source = readFileSync(new URL("./dbLegacy.ts", import.meta.url), "utf8");
    const position = source.indexOf("export async function recordTeamLocation(");
    expect(position).toBeGreaterThan(-1);
    const implementation = source.slice(position, source.indexOf("const evidenceFileTypes", position));
    expect(implementation).toContain(
      ".where(teamLocationAdvancePredicate(input.teamId,capturedAt))"
    );
    expect(implementation).toContain("await tx.insert(teamLocations)");
    expect(implementation).not.toContain("Math.floor(input.capturedAt.getTime()/1000)*1000");
    // The idempotent return must not bypass a live authorization or freshness
    // check after the duplicate lookup has waited for a database lock.
    const duplicate = implementation.match(/if\s*\(duplicate\)\s*\{([^}]+)\}/);
    expect(duplicate).not.toBeNull();
    const duplicateBody = duplicate![1];
    const boundary = duplicateBody.indexOf("await assertMutationTarget(tx,scope,team,input.expectedTenantId,input.session)");
    const freshness = duplicateBody.indexOf("assertRecentTeamLocation(input.capturedAt)");
    const earlyReturn = duplicateBody.indexOf("return;");
    expect(boundary).toBeGreaterThanOrEqual(0);
    expect(freshness).toBeGreaterThan(boundary);
    expect(earlyReturn).toBeGreaterThan(freshness);
    expect(duplicate!.index!).toBeLessThan(implementation.indexOf("await tx.insert(teamLocations)"));
  });
});

describe("GPS transactional authorization boundary",()=>{
  it("locks the actor and session and verifies the current team before location and audit writes",()=>{
    const source=readFileSync(new URL("./dbLegacy.ts",import.meta.url),"utf8");
    const start=source.indexOf("export async function recordTeamLocation(");
    const body=source.slice(start,source.indexOf("const evidenceFileTypes",start));
    const positions=[
      body.indexOf('from(users).where(eq(users.id, input.userId)).limit(1).for("update")'),
      body.indexOf("assertOperationalSessionAtWriteBoundary("),
      body.indexOf("from(localAuthSessions)"),
      body.indexOf("assertOwnTeam(actor,input.teamId)"),
      body.indexOf('from(teams).where(eq(teams.id,input.teamId)).limit(1).for("update")'),
      body.indexOf("team.organizationId !== input.expectedTenantId"),
      body.indexOf("assertRecentTeamLocation(input.capturedAt)"),
      body.indexOf("assertAcceptableTeamLocationAccuracy(input.accuracyMeters)"),
      body.indexOf("await tx.insert(teamLocations)"),
      body.indexOf("await tx.insert(auditLogs)"),
    ];
    expect(positions.every(value=>value>=0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a,b)=>a-b));
  });
});
