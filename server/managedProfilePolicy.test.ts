import { describe, expect, it } from "vitest";
import { managedProfileUnavailable, requiresManagedProfile } from "./managedProfilePolicy";

describe("S03 managed profile transition policy", () => {
  const ordinary = { role: "user" as const, openId: "ordinary", ownerOpenId: "owner", hasAssignmentHistory: true };
  it("keeps ordinary managed accounts in dynamic authorization", () => {
    expect(requiresManagedProfile(ordinary)).toBe(true);
    expect(managedProfileUnavailable({ ...ordinary, validAssignmentCount: 0 })).toBe(true);
    expect(managedProfileUnavailable({ ...ordinary, validAssignmentCount: 1 })).toBe(false);
  });
  it("preserves accounts without assignment history and administrative recovery", () => {
    for (const input of [
      { ...ordinary, hasAssignmentHistory: false },
      { ...ordinary, role: "admin" as const },
      { ...ordinary, openId: "owner" },
    ]) {
      expect(requiresManagedProfile(input)).toBe(false);
      expect(managedProfileUnavailable({ ...input, validAssignmentCount: 0 })).toBe(false);
    }
  });
  it("does not treat an unconfigured owner as a recovery identity", () => {
    expect(requiresManagedProfile({ ...ordinary, openId: "", ownerOpenId: "" })).toBe(true);
  });
});
