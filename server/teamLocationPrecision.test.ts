import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { teams, teamLocations } from "../drizzle/schema";

describe("GPS millisecond precision", () => {
  it("keeps the same precision for history, receipt and map", () => {
    for (const column of [teamLocations.capturedAt, teamLocations.receivedAt, teams.lastLocationAt]) {
      expect(column.getSQLType()).toBe("timestamp(3)");
    }
  });

  it("keeps adjacent samples distinct in the Drizzle driver", () => {
    const early = new Date("2026-01-10T12:00:00.321Z");
    const late = new Date(early.getTime() + 1);
    for (const column of [teamLocations.capturedAt, teams.lastLocationAt]) {
      expect(column.mapToDriverValue(early)).not.toEqual(column.mapToDriverValue(late));
    }
  });

  it("passes the original milliseconds into the write path", () => {
    const source = readFileSync("server/dbLegacy.ts", "utf8");
    const write = source.slice(source.indexOf("export async function recordTeamLocation("));
    expect(write).toContain("const capturedAt=new Date(input.capturedAt.getTime());");
    expect(write).toContain("teamLocationAdvancePredicate(input.teamId,capturedAt)");
  });
});
