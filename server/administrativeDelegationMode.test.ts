import { describe, expect, it } from "vitest";
import { AdministrativeDelegationDenied, delegationMode, isDelegationConcurrencyError } from "./administrativeDelegationMode";

describe("S03 delegation activation", () => {
  const isolated = { AXE_RUNTIME_ENV: "homologation", AXE_DEPLOYMENT_STAGE: "homologation" };
  it("preserves default behavior only without opt-in", () => {
    expect(delegationMode({})).toBe("legacy");
    expect(delegationMode({ ...isolated, AXE_DELEGATION_HOMOLOGATION_ENABLED: "false" })).toBe("legacy");
  });
  it("requires both explicit homologation labels and exact opt-in", () => {
    expect(delegationMode({ ...isolated, AXE_DELEGATION_HOMOLOGATION_ENABLED: "true" })).toBe("delegated");
    expect(delegationMode({ AXE_DELEGATION_HOMOLOGATION_ENABLED: "true" })).toBe("blocked");
    expect(delegationMode({ ...isolated, AXE_RUNTIME_ENV: "production", AXE_DELEGATION_HOMOLOGATION_ENABLED: "true" })).toBe("blocked");
    expect(delegationMode({ ...isolated, AXE_DEPLOYMENT_STAGE: "production", AXE_DELEGATION_HOMOLOGATION_ENABLED: "true" })).toBe("blocked");
    expect(delegationMode({ ...isolated, AXE_DELEGATION_HOMOLOGATION_ENABLED: "TRUE" })).toBe("blocked");
  });
  it("classifies bounded concurrency errors without relying on message text", () => {
    expect(isDelegationConcurrencyError({ cause: { code: "ER_LOCK_DEADLOCK" } })).toBe(true);
    expect(isDelegationConcurrencyError({ code: "ER_LOCK_WAIT_TIMEOUT" })).toBe(true);
    expect(isDelegationConcurrencyError(new AdministrativeDelegationDenied())).toBe(false);
    expect(isDelegationConcurrencyError(new Error("ER_LOCK_DEADLOCK"))).toBe(false);
    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    expect(isDelegationConcurrencyError(cycle)).toBe(false);
  });
});
