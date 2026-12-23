import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("R004 — atomic profile replacement source contract", () => {
  const source = readFileSync(resolve(import.meta.dirname, "dbLegacy.ts"), "utf8");
  const start = source.indexOf("export async function assignUserRole(");
  const end = source.indexOf("export async function setUserRoleAssignmentActive(", start);
  const body = source.slice(start, end);

  it("locks the account before replacing assignments and revoking sessions", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const steps = [
      "return db.transaction(async tx =>",
      '.for("update")',
      "await tx.update(userRoleAssignments)",
      "await tx.insert(userRoleAssignments)",
      "await tx.update(localAuthSessions)",
      "await tx.insert(auditLogs)",
      "return created;",
    ];
    let previous = -1;
    for (const step of steps) {
      const position = body.indexOf(step);
      expect(position, step).toBeGreaterThan(previous);
      previous = position;
    }
  });

  it("revokes only outstanding sessions belonging to the affected user", () => {
    expect(body).toContain("and(eq(localAuthSessions.userId, input.userId), isNull(localAuthSessions.revokedAt))");
    expect(body).toContain('action: "profile_replaced"');
  });
});
