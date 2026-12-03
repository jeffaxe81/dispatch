import { describe, expect, it } from "vitest";
import { evaluateDelegationContract, type DelegationContext, type DelegationScope } from "./administrativeDelegationContract";

const operational: DelegationScope = {
  roleCode: "operador", defaultScope: "organizacao", organizationId: 10,
  relationshipsVerified: true, permissionCodes: ["occurrences.view"],
};

function context(): DelegationContext {
  return {
    actor: {
      id: 1, active: true, isSuperAdministrator: false,
      permissions: ["roles.assign", "occurrences.view", "occurrences.edit"],
      scopes: [{ ...operational, roleCode: "administrador", permissionCodes: ["roles.assign", "occurrences.view", "occurrences.edit"] }],
    },
    target: { id: 2, active: true, isProtectedAdministrator: false, currentScopes: [operational] },
    operation: "assign", requested: { ...operational },
  };
}

describe("S03c.2b — candidate delegation contract", () => {
  it.each(["assign", "reactivate", "deactivate"] as const)("permits review of a verified same-organization %s", operation => {
    const input = context();
    expect(evaluateDelegationContract({ ...input, operation })).toBe("allow_organization_review");
  });

  it("requires an active actor with explicit assignment permission", () => {
    for (const actor of [{ ...context().actor, active: false }, { ...context().actor, permissions: [] }]) {
      expect(evaluateDelegationContract({ ...context(), actor })).toBe("deny_actor");
    }
  });

  it("rejects implicit, ambiguous or subordinate administrator scope", () => {
    const input = context();
    for (const scopes of [
      [],
      [...input.actor.scopes, ...input.actor.scopes],
      [{ ...input.actor.scopes[0], defaultScope: "equipe" as const, teamId: 20 }],
      [{ ...input.actor.scopes[0], teamId: 20 }],
      [{ ...input.actor.scopes[0], relationshipsVerified: false }],
      [{ ...input.actor.scopes[0], roleCode: "operador" }],
    ]) {
      expect(evaluateDelegationContract({ ...input, actor: { ...input.actor, scopes } })).toBe("deny_actor");
    }
  });

  it("rejects self-service, inactive and protected target accounts", () => {
    const input = context();
    for (const target of [
      { ...input.target, id: input.actor.id },
      { ...input.target, active: false },
      { ...input.target, isProtectedAdministrator: true },
      { ...input.target, currentScopes: [] },
      { ...input.target, currentScopes: [{ ...operational, organizationId: 11 }] },
      { ...input.target, currentScopes: [{ ...operational, relationshipsVerified: false }] },
    ]) {
      expect(evaluateDelegationContract({ ...input, target })).toBe("deny_target");
    }
  });

  it("requires explicit same-organization requested scope", () => {
    const input = context();
    for (const requested of [
      { ...operational, organizationId: 11 },
      { ...operational, organizationId: null, defaultScope: "global" as const },
      { ...operational, organizationId: null, defaultScope: "equipe" as const, teamId: 20 },
      { ...operational, relationshipsVerified: false },
      { ...operational, organizationId: 0 },
    ]) {
      expect(evaluateDelegationContract({ ...input, requested })).toBe("deny_scope");
    }
  });

  it("requires an explicit operational allowlist and subset of actor permissions", () => {
    const input = context();
    for (const requested of [
      { ...operational, permissionCodes: ["roles.assign"] },
      { ...operational, permissionCodes: ["occurrences.close"] },
      { ...operational, permissionCodes: ["unknown.permission"] },
      { ...operational, permissionCodes: ["*"] },
      { ...operational, roleCode: "administrador" },
      { ...operational, roleCode: "super_administrador" },
      { ...operational, roleCode: "homolog_observador" },
    ]) {
      expect(evaluateDelegationContract({ ...input, requested })).toBe("deny_permission");
    }
    expect(evaluateDelegationContract({
      ...input, requested: { ...operational, permissionCodes: ["occurrences.view", "occurrences.edit"] },
    })).toBe("allow_organization_review");
    expect(evaluateDelegationContract({
      ...input, target: { ...input.target, currentScopes: [{ ...operational, permissionCodes: ["users.edit"] }] },
    })).toBe("deny_target");
  });

  it("global review is separate and never bypasses actor or shape checks", () => {
    const input = context();
    const actor = { ...input.actor, isSuperAdministrator: true, scopes: [] };
    expect(evaluateDelegationContract({ ...input, actor })).toBe("allow_global_review");
    expect(evaluateDelegationContract({ ...input, actor: { ...actor, permissions: [] } })).toBe("deny_actor");
    expect(evaluateDelegationContract({ ...input, actor, requested: { ...operational, relationshipsVerified: false } })).toBe("deny_scope");
  });
});
