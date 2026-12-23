import { describe, expect, it } from "vitest";
import { assertRoleScopeRelationships, canUpdateRoleDefinition, filterCanonicalGlobalPermissions, isCanonicalGlobalScope, isRoleScopeAssignmentValid } from "./accessPolicies";

describe("proteção de perfis padrão", () => {
  it("impede desativação e alteração da matriz de perfis padrão", () => {
    expect(canUpdateRoleDefinition({ isSystem: true, active: false, permissionIdsProvided: false })).toBe(false);
    expect(canUpdateRoleDefinition({ isSystem: true, permissionIdsProvided: true })).toBe(false);
    expect(canUpdateRoleDefinition({ isSystem: true, permissionIdsProvided: false, defaultScopeProvided: true })).toBe(false);
  });

  it("permite administrar perfis personalizados", () => {
    expect(canUpdateRoleDefinition({ isSystem: false, active: false, permissionIdsProvided: true })).toBe(true);
  });

  it("impede concessão global quando há qualquer campo de escopo preenchido", () => {
    expect(isRoleScopeAssignmentValid({ defaultScope: "global" })).toBe(true);
    expect(isRoleScopeAssignmentValid({ defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null })).toBe(true);
    for (const input of [
      { organizationId: 1 },
      { organizationalUnitId: 2 },
      { teamId: 3 },
      { organizationId: 0 },
      { organizationId: -1, teamId: null },
      { organizationId: 10, organizationalUnitId: 20, teamId: 30 },
    ]) {
      const scope = { defaultScope: "global" as const, ...input };
      expect(isCanonicalGlobalScope(scope)).toBe(false);
      expect(isRoleScopeAssignmentValid(scope)).toBe(false);
    }
  });

  it("não emite permissão dinâmica para vínculo global malformado", () => {
    const rows = [
      { code: "system.configure", defaultScope: "global" as const, organizationId: 10, organizationalUnitId: null, teamId: null },
      { code: "reports.view", defaultScope: "global" as const, organizationId: null, organizationalUnitId: null, teamId: null },
      { code: "occurrences.view", defaultScope: "organizacao" as const, organizationId: 10, organizationalUnitId: null, teamId: null },
      { code: "occurrences.transition", defaultScope: "equipe" as const, organizationId: 10, organizationalUnitId: null, teamId: 7 },
    ];
    expect(filterCanonicalGlobalPermissions(rows).map(row => row.code))
      .toEqual(["reports.view", "occurrences.view", "occurrences.transition"]);
  });

  it("preserva o escopo QA por organização e equipe sem atribuir poderes globais", () => {
    const profile = { defaultScope: "equipe" as const, organizationId: 10, teamId: 7 };
    expect(isRoleScopeAssignmentValid(profile)).toBe(true);
    expect(isCanonicalGlobalScope(profile)).toBe(false);
    expect(isRoleScopeAssignmentValid({ defaultScope: "organizacao", organizationId: 10 })).toBe(true);
  });

  it("exige os vínculos mínimos para cada escopo de papel", () => {
    expect(isRoleScopeAssignmentValid({ defaultScope: "organizacao" })).toBe(false);
    expect(isRoleScopeAssignmentValid({ defaultScope: "organizacao", organizationId: 1 })).toBe(true);
    expect(isRoleScopeAssignmentValid({ defaultScope: "unidade", organizationId: 1 })).toBe(false);
    expect(isRoleScopeAssignmentValid({ defaultScope: "unidade", organizationId: 1, organizationalUnitId: 2 })).toBe(true);
    expect(isRoleScopeAssignmentValid({ defaultScope: "equipe", teamId: 3 })).toBe(true);
  });
});

describe("S02.4b — consistência dos vínculos RBAC", () => {
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejeita identificador inválido %s em qualquer nível fornecido", id => {
      expect(isRoleScopeAssignmentValid({ defaultScope: "organizacao", organizationId: id })).toBe(false);
      expect(isRoleScopeAssignmentValid({ defaultScope: "unidade", organizationId: 10, organizationalUnitId: id })).toBe(false);
      expect(isRoleScopeAssignmentValid({ defaultScope: "equipe", teamId: 7, organizationId: id })).toBe(false);
    },
  );

  it("preserva vínculo composto válido e equipe sem empresa explícita", () => {
    expect(() => assertRoleScopeRelationships({
      defaultScope: "equipe", organizationId: 10, organizationalUnitId: 20, teamId: 7,
    }, { unit: { organizationId: 10 }, team: { organizationId: 10, organizationalUnitId: 20 } })).not.toThrow();
    expect(() => assertRoleScopeRelationships({
      defaultScope: "equipe", teamId: 7,
    }, { team: { organizationId: 10, organizationalUnitId: 20 } })).not.toThrow();
  });

  it("nega combinação de empresa, unidade ou equipe incompatível", () => {
    const scope = { defaultScope: "equipe" as const, organizationId: 10, organizationalUnitId: 20, teamId: 7 };
    expect(() => assertRoleScopeRelationships(scope, { unit: { organizationId: 11 }, team: { organizationId: 10, organizationalUnitId: 20 } })).toThrow("unidade");
    expect(() => assertRoleScopeRelationships(scope, { unit: { organizationId: 10 }, team: { organizationId: 11, organizationalUnitId: 20 } })).toThrow("equipe");
    expect(() => assertRoleScopeRelationships(scope, { unit: { organizationId: 10 }, team: { organizationId: 10, organizationalUnitId: 21 } })).toThrow("equipe");
    expect(() => assertRoleScopeRelationships(scope, { unit: { organizationId: 10 }, team: null })).toThrow("equipe");
    expect(() => assertRoleScopeRelationships(scope, { unit: null, team: { organizationId: 10, organizationalUnitId: 20 } })).toThrow("unidade");
  });
});
