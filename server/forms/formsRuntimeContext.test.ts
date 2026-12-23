import { describe, expect, it, vi } from "vitest";
import { createFormsRuntimeContextFactory } from "./formsRuntimeContext";

const user = { id: 9, teamId: 4, active: true, operationalRole: "supervisor" } as any;

describe("D-008 runtime context", () => {
  it("resolve tenant, service, permissões e escopos operacionais", async () => {
    const createService = vi.fn(() => ({ list: vi.fn() }));
    const assertIncidentScope = vi.fn(async () => undefined);
    const assertFieldActivityScope = vi.fn(async () => undefined);
    const assertSubmissionScope = vi.fn(async () => undefined);
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => 7),
      getAccessSnapshot: vi.fn(async () => ({ assignments: [{ roleCode: "forms_supervisor" }], permissions: new Set(["forms.view"]) })),
      createService,
      assertIncidentScope,
      assertFieldActivityScope,
      assertSubmissionScope,
    });
    const ctx = await factory({ user });
    expect(ctx.tenantId).toBe(7);
    expect(createService).toHaveBeenCalledWith(7);
    await expect(ctx.hasPermission("forms.view")).resolves.toBe(true);
    await expect(ctx.hasPermission("forms.fill")).resolves.toBe(false);
    await ctx.assertIncidentScope("88");
    expect(assertIncidentScope).toHaveBeenCalledWith(user, 7, "88");
    await ctx.assertFieldActivityScope("41");
    expect(assertFieldActivityScope).toHaveBeenCalledWith(user, 7, "41");
    await ctx.assertSubmissionScope(21);
    expect(assertSubmissionScope).toHaveBeenCalledWith(user, 7, 21);
  });

  it("resolve tenant de usuário sem equipe pela única organização autorizada nos assignments", async () => {
    const teamlessUser = { ...user, teamId: null, operationalRole: "administrador" };
    const createService = vi.fn(() => ({}));
    const getAccessSnapshot = vi.fn(async () => ({ assignments: [{ roleCode: "administrador", organizationId: 77 }], permissions: new Set(["forms.view"]) }));
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => null),
      getAccessSnapshot,
      createService,
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user: teamlessUser });
    expect(ctx.tenantId).toBe(77);
    expect(createService).toHaveBeenCalledWith(77);
  });

  it("respeita x-organization-id quando o usuário possui mais de uma empresa autorizada", async () => {
    const teamlessUser = { ...user, teamId: null, operationalRole: "administrador" };
    const createService = vi.fn(() => ({}));
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => null),
      getAccessSnapshot: vi.fn(async () => ({ assignments: [{ organizationId: 77 }, { organizationId: 88 }], permissions: new Set(["forms.view"]) })),
      createService,
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user: teamlessUser, req: { headers: { "x-organization-id": "88" } } });
    expect(ctx.tenantId).toBe(88);
    expect(createService).toHaveBeenCalledWith(88);
  });

  it("usa fallback legado de formulários somente quando não existem assignments dinâmicos", async () => {
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => 7),
      getAccessSnapshot: vi.fn(async () => ({ assignments: [], permissions: new Set() })),
      createService: vi.fn(() => ({})),
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user });
    await expect(ctx.hasPermission("forms.fill")).resolves.toBe(true);
    await expect(ctx.hasPermission("forms.publish")).resolves.toBe(false);
  });

  it("não restaura permissões legadas depois de revogar o último vínculo gerenciado", async () => {
    const managed = { ...user, role: "user", openId: "synthetic-managed", operationalRole: "supervisor" };
    const snapshot = { assignments: [], permissions: new Set<string>(), hasAssignmentHistory: true, hasHistoricQaRole: false };
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => 7),
      getAccessSnapshot: vi.fn(async () => snapshot),
      createService: vi.fn(() => ({})),
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user: managed });
    for (const permission of ["forms.view", "forms.fill", "forms.responses.view", "forms.responses.correct"] as const) {
      await expect(ctx.hasPermission(permission)).resolves.toBe(false);
    }
  });

  it("não restaura permissões legadas para conta com histórico QA, inclusive administrador base", async () => {
    const qa = { ...user, role: "admin", openId: "synthetic-qa", operationalRole: "administrador" };
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => 7),
      getAccessSnapshot: vi.fn(async () => ({
        assignments: [], permissions: new Set<string>(), hasAssignmentHistory: true, hasHistoricQaRole: true,
      })),
      createService: vi.fn(() => ({})),
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user: qa });
    await expect(ctx.hasPermission("forms.view")).resolves.toBe(false);
    await expect(ctx.hasPermission("forms.responses.view")).resolves.toBe(false);
  });

  it("preserva recuperação de administrador base sem histórico QA", async () => {
    const admin = { ...user, role: "admin", openId: "synthetic-admin", operationalRole: "administrador" };
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => 7),
      getAccessSnapshot: vi.fn(async () => ({
        assignments: [], permissions: new Set<string>(), hasAssignmentHistory: true, hasHistoricQaRole: false,
      })),
      createService: vi.fn(() => ({})),
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    const ctx = await factory({ user: admin });
    await expect(ctx.hasPermission("forms.view")).resolves.toBe(true);
    await expect(ctx.hasPermission("forms.responses.view")).resolves.toBe(true);
  });

  it("falha fechado sem usuário ou tenant", async () => {
    const factory = createFormsRuntimeContextFactory({
      findTeamOrganizationId: vi.fn(async () => null),
      getAccessSnapshot: vi.fn(async () => ({ assignments: [], permissions: new Set() })),
      createService: vi.fn(),
      assertIncidentScope: vi.fn(),
      assertFieldActivityScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
    });
    await expect(factory({ user: null })).rejects.toThrow(/autenticado/i);
    await expect(factory({ user })).rejects.toThrow(/tenant|organização/i);
  });
});
