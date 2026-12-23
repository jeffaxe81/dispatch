import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { mustUseDynamicAuthorization } from "../shared/homologationProfiles";
import { evaluatePermission, evaluateTeamScope, hasBaseSuperAdministratorAccess, hasAdministratorAssignment, hasAdministratorAssignmentForOrganization, hasSuperAdministratorAssignment, requiresExplicitTeamSelection, resolveEffectivePermissions, selectPermissionGrants, assertLockedMutationTarget, type LockedMutationPermissionScope } from "./accessControl";

describe("R003 — access.me must not show legacy grants after QA expiry", () => {
  const catalog = ["system.configure", "occurrences.create", "audit.view"];
  it("denies every catalog permission when only expired QA history remains", () => {
    const dynamic = mustUseDynamicAuthorization(0, true);
    expect(dynamic).toBe(true);
    const values = resolveEffectivePermissions({
      active: true, operationalRole: "administrador",
      hasDynamicAssignments: dynamic, dynamicPermissions: [],
    },catalog);
    expect(values).toEqual([]);
  });

  it("does not change legacy access for identities with no QA history", () => {
    expect(mustUseDynamicAuthorization(0,false)).toBe(false);
    expect(resolveEffectivePermissions({
      active:true, operationalRole:"administrador",
      hasDynamicAssignments:mustUseDynamicAuthorization(0,false),
      dynamicPermissions: [],
    }, catalog)).toContain("system.configure");
  });

  it("enforces the same legacy-fallback gate in the user-visible access.me response", () => {
    const src=fs.readFileSync(path.resolve(import.meta.dirname,"accessControl.ts"),"utf8");
    const start=src.indexOf("export async function getEffectiveAccess(");
    const end=src.indexOf("export async function assertPermission(",start);
    expect(start).toBeGreaterThan(-1);
    const segment=src.slice(start,end);
    expect(segment).toContain(
      "hasDynamicAssignments: mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole)",
    );
  });
});

describe("decisão de permissões RBAC", () => {
  it("mantém a compatibilidade de administrador legado durante a transição", () => {
    expect(evaluatePermission({ active: true, operationalRole: "administrador", hasDynamicAssignments: false, dynamicPermissions: [] }, "system.configure")).toBe(true);
    expect(evaluatePermission({ active: true, operationalRole: "agente", hasDynamicAssignments: false, dynamicPermissions: [] }, "occurrences.transition")).toBe(true);
  });

  it("mantém permissões de perfis legados quando não há catálogo dinâmico migrado", () => {
    expect(resolveEffectivePermissions({ active: true, operationalRole: "operador", hasDynamicAssignments: false, dynamicPermissions: [] }, [])).toEqual(expect.arrayContaining(["occurrences.view", "occurrences.create", "dispatch.view"]));
    expect(resolveEffectivePermissions({ active: true, operationalRole: "administrador", hasDynamicAssignments: false, dynamicPermissions: [] }, [])).toContain("*");
  });

  it("aceita permissões dinâmicas do módulo de integrações", () => {
    expect(evaluatePermission({ active: true, operationalRole: "operador", hasDynamicAssignments: true, dynamicPermissions: ["integrations.view"] }, "integrations.view")).toBe(true);
    expect(evaluatePermission({ active: true, operationalRole: "operador", hasDynamicAssignments: true, dynamicPermissions: ["integrations.view"] }, "workflow.execute")).toBe(false);
  });

  it("reconhece jornada dinâmica sem conceder controle ao agente legado", () => {
    expect(evaluatePermission({
      active: true,
      operationalRole: "agente",
      hasDynamicAssignments: true,
      dynamicPermissions: ["work_shifts.view", "work_shifts.control"],
    }, "work_shifts.control")).toBe(true);

    expect(evaluatePermission({
      active: true,
      operationalRole: "agente",
      hasDynamicAssignments: false,
      dynamicPermissions: [],
    }, "work_shifts.control")).toBe(false);

    expect(evaluatePermission({
      active: true,
      operationalRole: "administrador",
      hasDynamicAssignments: false,
      dynamicPermissions: [],
    }, "work_shifts.control")).toBe(true);
  });

  it("nega permissões para usuário inativo", () => {
    expect(evaluatePermission({ active: false, operationalRole: "administrador", hasDynamicAssignments: false, dynamicPermissions: [] }, "users.edit")).toBe(false);
  });

  it("usa a matriz dinâmica quando o usuário possui papel atribuído", () => {
    expect(evaluatePermission({ active: true, operationalRole: "administrador", hasDynamicAssignments: true, dynamicPermissions: ["reports.view"] }, "users.edit")).toBe(false);
    expect(evaluatePermission({ active: true, operationalRole: "operador", hasDynamicAssignments: true, dynamicPermissions: ["reports.view"] }, "reports.view")).toBe(true);
  });

  it("respeita escopo de organização, unidade e equipe", () => {
    const team = { id: 7, organizationId: 10, organizationalUnitId: 20 };
    expect(evaluateTeamScope([{ roleCode: "gestor", defaultScope: "organizacao", organizationId: 10, organizationalUnitId: null, teamId: null }], team)).toBe(true);
    expect(evaluateTeamScope([{ roleCode: "supervisor", defaultScope: "unidade", organizationId: 10, organizationalUnitId: 20, teamId: null }], team)).toBe(true);
    expect(evaluateTeamScope([{ roleCode: "agente_campo", defaultScope: "equipe", organizationId: null, organizationalUnitId: null, teamId: 8 }], team)).toBe(false);
  });

  it("nega acesso por grants globais inconsistentes mesmo quando a equipe coincide", () => {
    const team = { id: 7, organizationId: 10, organizationalUnitId: 20 };
    for (const malformed of [
      { roleCode: "administrador", defaultScope: "global", organizationId: 10, organizationalUnitId: null, teamId: null },
      { roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: 20, teamId: null },
      { roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: 7 },
    ] as const) {
      expect(evaluateTeamScope([malformed], team, 10)).toBe(false);
      expect(requiresExplicitTeamSelection([malformed])).toBe(true);
      expect(hasAdministratorAssignmentForOrganization([malformed], 10)).toBe(false);
      expect(hasAdministratorAssignment([malformed])).toBe(false);
    }
    const invalidSuperAdmin = {
      roleCode: "super_administrador", defaultScope: "global",
      organizationId: 10, organizationalUnitId: null, teamId: null,
    } as const;
    expect(hasSuperAdministratorAssignment([invalidSuperAdmin])).toBe(false);
  });

  it("não permite que escopo global atravesse a empresa ativa", () => {
    const globalAssignment = [{ roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }] as const;
    const sameTenantTeam = { id: 7, organizationId: 10, organizationalUnitId: 20 };
    const otherTenantTeam = { id: 8, organizationId: 11, organizationalUnitId: 21 };
    expect((evaluateTeamScope as any)(globalAssignment, sameTenantTeam, 10)).toBe(true);
    expect((evaluateTeamScope as any)(globalAssignment, otherTenantTeam, 10)).toBe(false);
  });

  it("exige filtro de equipe para papéis dinâmicos sem escopo global", () => {
    expect(requiresExplicitTeamSelection([{ roleCode: "gestor", defaultScope: "organizacao", organizationId: 10, organizationalUnitId: null, teamId: null }])).toBe(true);
    expect(requiresExplicitTeamSelection([{ roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }])).toBe(false);
    expect(requiresExplicitTeamSelection([])).toBe(false);
  });

  it("reconhece exclusivamente a atribuição do perfil Super Administrador", () => {
    expect(hasSuperAdministratorAssignment([{ roleCode: "super_administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }])).toBe(true);
    expect(hasSuperAdministratorAssignment([{ roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }])).toBe(false);
  });

  it("reconhece somente o perfil Administrador como aprovador de integração produtiva", () => {
    expect(hasAdministratorAssignment([{ roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }])).toBe(true);
    expect(hasAdministratorAssignment([{ roleCode: "supervisor", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }])).toBe(false);
  });

  it("limita aprovação dinâmica de integração ao tenant autorizado", () => {
    const globalAdmin = [{ roleCode: "administrador", defaultScope: "global", organizationId: null, organizationalUnitId: null, teamId: null }] as const;
    const tenantAdmin = [{ roleCode: "administrador", defaultScope: "organizacao", organizationId: 10, organizationalUnitId: null, teamId: null }] as const;
    const otherTenantAdmin = [{ roleCode: "administrador", defaultScope: "organizacao", organizationId: 11, organizationalUnitId: null, teamId: null }] as const;
    const supervisor = [{ roleCode: "supervisor", defaultScope: "organizacao", organizationId: 10, organizationalUnitId: null, teamId: null }] as const;

    expect(hasAdministratorAssignmentForOrganization(globalAdmin as any, 10)).toBe(true);
    expect(hasAdministratorAssignmentForOrganization(tenantAdmin as any, 10)).toBe(true);
    expect(hasAdministratorAssignmentForOrganization(otherTenantAdmin as any, 10)).toBe(false);
    expect(hasAdministratorAssignmentForOrganization(supervisor as any, 10)).toBe(false);
    expect(hasAdministratorAssignmentForOrganization(tenantAdmin as any, 0)).toBe(false);
  });
});

describe("F02 — contas inativas", () => {
  it("nega permissões efetivas legadas e dinâmicas, inclusive catálogo vazio", () => {
    for (const hasDynamicAssignments of [false, true]) {
      for (const catalog of [[], ["system.configure", "users.edit"]]) {
        expect(resolveEffectivePermissions({ active: false, operationalRole: "administrador", hasDynamicAssignments, dynamicPermissions: ["system.configure", "users.edit"] }, catalog)).toEqual([]);
      }
    }
  });
});

describe("F03 — consistência de escopo multi-tenant", () => {
  const team = { id: 7, organizationId: 10, organizationalUnitId: 20 };
  const grant = { roleCode: "agente_campo", defaultScope: "equipe" as const, organizationId: 10, organizationalUnitId: 20, teamId: 7 };

  it("preserva o acesso de equipe com vínculos consistentes e o grant legado sem vínculos opcionais", () => {
    expect(evaluateTeamScope([grant], team, 10)).toBe(true);
    expect(evaluateTeamScope([{ ...grant, organizationId: null, organizationalUnitId: null }], team, 10)).toBe(true);
  });

  it("nega vínculo de outra organização mesmo quando o ID da equipe coincide", () => {
    expect(evaluateTeamScope([{ ...grant, organizationId: 11 }], team, 10)).toBe(false);
    expect(evaluateTeamScope([{ ...grant, organizationId: 11 }], team)).toBe(false);
  });

  it("nega vínculo de outra unidade mesmo quando o ID da equipe coincide", () => {
    expect(evaluateTeamScope([{ ...grant, organizationalUnitId: 21 }], team, 10)).toBe(false);
  });

  it("nega identificadores de escopo inválidos e preserva a fronteira do tenant ativo", () => {
    expect(evaluateTeamScope([{ ...grant, organizationId: 0 }], team)).toBe(false);
    expect(evaluateTeamScope([{ ...grant, organizationalUnitId: -1 }], team)).toBe(false);
    expect(evaluateTeamScope([grant], team, 11)).toBe(false);
  });
});

describe("F02/F03 — recuperação administrativa e escopos inválidos", () => {
  it("exige conta ativa e proprietário explicitamente configurado", () => {
    const user = { active: true, role: "user" as const, openId: "" };
    expect(hasBaseSuperAdministratorAccess(user, "")).toBe(false);
    expect(hasBaseSuperAdministratorAccess({ ...user, openId: "owner" }, "owner")).toBe(true);
    expect(hasBaseSuperAdministratorAccess({ ...user, openId: "other" }, "owner")).toBe(false);
    expect(hasBaseSuperAdministratorAccess({ ...user, role: "admin" }, "")).toBe(true);
    expect(hasBaseSuperAdministratorAccess({ ...user, active: false, role: "admin" }, "")).toBe(false);
    expect(hasBaseSuperAdministratorAccess({ ...user, active: false, openId: "owner" }, "owner")).toBe(false);
  });

  it("rejeita escopos administrativos estruturalmente inválidos", () => {
    const grant = { roleCode: "administrador", defaultScope: "organizacao" as const, organizationId: 10, organizationalUnitId: null, teamId: null };
    expect(hasAdministratorAssignment([grant])).toBe(true);
    expect(hasAdministratorAssignmentForOrganization([grant], 10)).toBe(true);
    for (const malformed of [
      { ...grant, organizationId: null },
      { ...grant, teamId: -1 },
      { ...grant, defaultScope: "unidade" as const },
      { ...grant, defaultScope: "equipe" as const },
    ]) {
      expect(hasAdministratorAssignment([malformed])).toBe(false);
      expect(hasAdministratorAssignmentForOrganization([malformed], 10)).toBe(false);
    }
    expect(hasAdministratorAssignmentForOrganization([{ ...grant, organizationId: Number.MAX_SAFE_INTEGER + 1 }], Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });
});

describe("T07 — não combina permissão e escopo de papéis distintos", () => {
  const team = { id: 7, organizationId: 10, organizationalUnitId: 20 };
  const manage = { code: "work_shift_operations.manage", roleCode: "gestor",
    defaultScope: "equipe" as const, organizationId: 10, organizationalUnitId: 20, teamId: 8 };
  const view = { ...manage, code: "work_shift_operations.view", roleCode: "observador", teamId: 7 };
  const globalView = { ...view, defaultScope: "global" as const, organizationId: null, organizationalUnitId: null, teamId: null };
  it("não herda escopo de consulta para gerência nem filtro global de outro papel", () => {
    const grants = selectPermissionGrants([manage, view, globalView], manage.code, "production", "false");
    expect(grants).toEqual([manage]);
    expect(evaluateTeamScope(grants, team, 10)).toBe(false);
    expect(requiresExplicitTeamSelection(grants)).toBe(true);
    expect(evaluateTeamScope(grants, {...team,id:8}, 10)).toBe(true);
  });
  it("mantém identificadores explícitos como restrições mesmo em papéis organizacionais", () => {
    const orgGrant = {...manage,defaultScope:"organizacao" as const};
    expect(evaluateTeamScope([orgGrant],team,10)).toBe(false);
    expect(evaluateTeamScope([orgGrant],{...team,id:8},10)).toBe(true);
    expect(evaluateTeamScope([{...orgGrant,teamId:null,organizationalUnitId:21}],team,10)).toBe(false);
  });
  it("não recupera grants inválidos ou de homologação inativa", () => {
    const qa = {...manage,roleCode:"homolog_executor"};
    expect(selectPermissionGrants([qa,{...manage,teamId:0}],manage.code,"production","false")).toEqual([]);
    expect(selectPermissionGrants([qa],manage.code,"homologation","true")).toEqual([qa]);
  });
});

describe("locked dynamic mutation scope",()=>{
  const now=Date.UTC(2026,11,17);
  const team={id:9,organizationId:8,organizationalUnitId:4};
  const unitGrant={code:"occurrences.transition",roleCode:"unit_field",defaultScope:"unidade" as const,
    organizationId:8,organizationalUnitId:4,teamId:null,expiresAt:new Date(now+1000)};
  const scope:LockedMutationPermissionScope={usesDynamicRoles:true,grants:[unitGrant]};
  it("allows the locked unit only while the exact grant is live",()=>{
    expect(()=>assertLockedMutationTarget(scope,team,8,now)).not.toThrow();
    expect(()=>assertLockedMutationTarget(scope,{...team,organizationalUnitId:5},8,now)).toThrow(/Escopo/);
    expect(()=>assertLockedMutationTarget(scope,team,8,now+1000)).toThrow(/expirado/);
    expect(()=>assertLockedMutationTarget(scope,team,9,now)).toThrow(/empresa/);
  });
  it("never expands a team/unit grant to a teamless incident",()=>{
    expect(()=>assertLockedMutationTarget(scope,undefined,8,now)).toThrow(/Escopo/);
    const orgScope:LockedMutationPermissionScope={usesDynamicRoles:true,grants:[{...unitGrant,
      defaultScope:"organizacao",organizationalUnitId:null}]};
    expect(()=>assertLockedMutationTarget(orgScope,undefined,8,now)).not.toThrow();
    expect(()=>assertLockedMutationTarget(orgScope,undefined,9,now)).toThrow(/Escopo/);
    expect(()=>assertLockedMutationTarget({...orgScope,grants:[]},undefined,8,now)).toThrow(/Escopo/);
  });
});
