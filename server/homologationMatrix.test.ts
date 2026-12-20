import { TRPCError } from "@trpc/server";
import { SignJWT } from "jose";
import { randomBytes } from "node:crypto";
import { COOKIE_NAME } from "../shared/const";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  assertGlobalPermission: vi.fn(),
  assertOrganizationPermission: vi.fn(),
  requireActiveTenant: vi.fn(),
  listProfilePhotoReconciliationCandidates: vi.fn(),
  assertSuperAdministrator: vi.fn(),
  resolveAuthorizedTeamFilter: vi.fn(),
  getDashboardData: vi.fn(),
  createIncident: vi.fn(),
  listIncidents: vi.fn(),
  createTeam: vi.fn(),
  createVehicle: vi.fn(),
  listOperationLogs: vi.fn(),
  listUsersForAdministration: vi.fn(),
  listUsersWithAccess: vi.fn(),
  createAccessPermission: vi.fn(),
  createAccessRole: vi.fn(),
  getOperationalMapSettings: vi.fn(),
  updateGeneralMapSettings: vi.fn(),
  listExternalIncidentReviews: vi.fn(),
  confirmExternalIncidentReview: vi.fn(),
}));

vi.mock("./accessControl", async importOriginal => ({
  ...(await importOriginal<typeof import("./accessControl")>()),
  assertPermission: mocks.assertPermission,
  assertGlobalPermission: mocks.assertGlobalPermission,
  assertOrganizationPermission: mocks.assertOrganizationPermission,
  assertSuperAdministrator: mocks.assertSuperAdministrator,
  resolveAuthorizedTeamFilter: mocks.resolveAuthorizedTeamFilter,
}));

vi.mock("./tenantOperational", async importOriginal => ({
  ...(await importOriginal<typeof import("./tenantOperational")>()),
  requireActiveTenant: mocks.requireActiveTenant,
}));

vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDashboardData: mocks.getDashboardData,
  createIncident: mocks.createIncident,
  listIncidents: mocks.listIncidents,
  createTeam: mocks.createTeam,
  createVehicle: mocks.createVehicle,
  listOperationLogs: mocks.listOperationLogs,
  listUsersForAdministration: mocks.listUsersForAdministration,
  listUsersWithAccess: mocks.listUsersWithAccess,
  createAccessPermission: mocks.createAccessPermission,
  createAccessRole: mocks.createAccessRole,
  getOperationalMapSettings: mocks.getOperationalMapSettings,
  updateGeneralMapSettings: mocks.updateGeneralMapSettings,
  listExternalIncidentReviews: mocks.listExternalIncidentReviews,
  confirmExternalIncidentReview: mocks.confirmExternalIncidentReview,
  listProfilePhotoReconciliationCandidates: mocks.listProfilePhotoReconciliationCandidates,
}));

import { appRouter } from "./routers";

function context(active = true, cookie?: string): TrpcContext {
  return {
    user: {
      id: 901,
      openId: "homologacao-controlada",
      name: "Homologação Controlada",
      email: "homologacao@example.invalid",
      loginMethod: "test",
      role: "admin",
      operationalRole: "administrador",
      teamId: null,
      active,
      createdAt: new Date("2026-08-21T00:00:00.000Z"),
      updatedAt: new Date("2026-08-21T00:00:00.000Z"),
      lastSignedIn: new Date("2026-08-21T00:00:00.000Z"),
    },
    req: { headers: cookie ? { cookie } : {}, protocol: "https" } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

// Unit-only fixture: sign a real JWT using the dedicated unit-test secret.
// The persistence layer is mocked; durable registry checks are covered in MySQL CI.
async function signedFixture(userId = 901) {
  const key = "unit-test-only-session-secret-2026";
  if (process.env.NODE_ENV !== "test" || process.env.JWT_SECRET !== key)
    throw new Error("Dedicated unit-test secret required.");
  const now = Math.floor(Date.now() / 1000);
  const jti = randomBytes(32).toString("hex");
  const exp = now + 300;
  const jwt = await new SignJWT({ userId, kind: "local" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("axe-dispatch-local").setAudience("axe-dispatch")
    .setJti(jti).setIssuedAt(now).setExpirationTime(exp)
    .sign(new TextEncoder().encode(key));
  return { cookie: COOKIE_NAME + "=" + jwt, identity: { userId, jti, expiresAt: new Date(exp * 1000) } };
}

const incidentInput = {
  category: "Teste controlado", priority: "alta" as const, origin: "central" as const,
  description: "Ocorrência sintética para homologação.", address: "Endereço sintético",
  latitude: -27.1, longitude: -48.9,
};

describe("matriz controlada de homologação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertPermission.mockResolvedValue(undefined);
    mocks.assertGlobalPermission.mockResolvedValue(undefined);
    mocks.assertOrganizationPermission.mockResolvedValue(undefined);
    mocks.requireActiveTenant.mockResolvedValue(11);
    mocks.listProfilePhotoReconciliationCandidates.mockResolvedValue({ rows: [], total: 0 });
    mocks.assertSuperAdministrator.mockResolvedValue(undefined);
    mocks.resolveAuthorizedTeamFilter.mockImplementation(async (user: unknown, teamId: number | undefined, permission: string) => { await mocks.assertPermission(user, permission); return teamId; });
    mocks.getDashboardData.mockResolvedValue({ counters: {}, queue: [], teams: [], map: { incidents: [], teams: [] } });
    mocks.createIncident.mockResolvedValue({ id: 41, code: "HOMOLOG-41" });
    mocks.listIncidents.mockResolvedValue({ rows: [{ incident: { code: "HOMOLOG-41", status: "triagem", priority: "alta", category: "Teste controlado", address: "Endereço sintético", createdAt: new Date("2026-08-21T00:00:00.000Z") }, teamCode: "EQ-H" }], total: 1 });
    mocks.createTeam.mockResolvedValue({ id: 71, code: "EQ-H" });
    mocks.createVehicle.mockResolvedValue({ id: 81, prefix: "VTR-H" });
    mocks.listOperationLogs.mockResolvedValue({ rows: [], total: 0 });
    mocks.listUsersForAdministration.mockResolvedValue([]);
    mocks.listUsersWithAccess.mockResolvedValue({ rows: [], total: 0 });
    mocks.createAccessPermission.mockResolvedValue({ id: 11, code: "homologacao.executar" });
    mocks.createAccessRole.mockResolvedValue({ id: 12, code: "homologacao_controlada" });
    mocks.getOperationalMapSettings.mockResolvedValue({ centerLatitude: -27.0976, centerLongitude: -48.9104, defaultZoom: 13, mapType: "roadmap", trafficEnabled: true, autoFitEnabled: true, fallbackMode: "automatic" });
    mocks.updateGeneralMapSettings.mockResolvedValue({ success: true });
    mocks.listExternalIncidentReviews.mockResolvedValue([{ review: { id: 77, status: "pendente" }, workflowName: "ALRT" }]);
    mocks.confirmExternalIncidentReview.mockResolvedValue({ reviewId: 77, incident: { id: 88, code: "HML-88" } });
  });

  it("simula a cadeia administrativa de painel, ocorrência, equipe, viatura, auditoria e exportação sem persistência", async () => {
    const fixture = await signedFixture();
    const caller = appRouter.createCaller(context(true, fixture.cookie));

    await caller.dashboard.summary();
    const incident = await caller.incidents.create(incidentInput);
    await caller.teams.create({ code: "EQ-H", name: "Equipe de Homologação", agency: "AXE Sistemas" });
    await caller.vehicles.create({ prefix: "VTR-H", licensePlate: "HOM0L01", type: "Viatura" });
    await caller.audit.operations({ page: 1, pageSize: 25 });
    const exported = await caller.incidents.export({});

    expect(incident).toEqual({ id: 41, code: "HOMOLOG-41" });
    expect(exported).toEqual([{ codigo: "HOMOLOG-41", situacao: "triagem", prioridade: "alta", tipificacao: "Teste controlado", endereco: "Endereço sintético", equipe: "EQ-H", criadoEm: "2026-08-21T00:00:00.000Z" }]);
    expect(mocks.assertPermission.mock.calls.map(([, permission]) => permission)).toEqual(expect.arrayContaining(["occurrences.view", "occurrences.create", "teams.manage", "vehicles.manage", "audit.view", "reports.export"]));
    expect(mocks.createIncident).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, session: expect.objectContaining(fixture.identity) }));
    expect(mocks.createTeam).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, session: expect.objectContaining(fixture.identity) }));
    expect(mocks.createVehicle).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, session: expect.objectContaining(fixture.identity) }));
  });

  it("recusa criação sem JWT ou com JWT de outro usuário antes do escritor", async () => {
    const other = await signedFixture(902);
    for (const cookie of [undefined, other.cookie]) {
      const caller = appRouter.createCaller(context(true, cookie));
      await expect(caller.incidents.create(incidentInput)).rejects.toThrow("Sessão de operação inválida");
    }
    expect(mocks.createIncident).not.toHaveBeenCalled();
  });

  it("simula a administração de usuários, acessos e catálogo local de permissões", async () => {
    const fixture = await signedFixture();
    const caller = appRouter.createCaller(context(true, fixture.cookie));

    await caller.administration.users();
    await caller.access.users({ page: 1, pageSize: 25 });
    await caller.access.createPermission({ code: "homologacao.executar", resource: "homologacao", action: "executar", description: "Permissão sintética." });
    await caller.access.createRole({ code: "homologacao_controlada", name: "Homologação controlada", defaultScope: "global", permissionIds: [11] });

    expect(mocks.assertPermission.mock.calls.map(([, permission]) => permission)).toEqual(["users.view", "users.view", "roles.create", "roles.create"]);
    expect(mocks.createAccessPermission).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, code: "homologacao.executar", session: expect.objectContaining(fixture.identity) }));
    expect(mocks.createAccessRole).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, code: "homologacao_controlada", session: expect.objectContaining(fixture.identity) }));
  });

  it("protege configurações globais por Super Administrador e preserva a auditoria no escritor", async () => {
    const fixture = await signedFixture();
    const caller = appRouter.createCaller(context(true, fixture.cookie));

    await caller.settings.generalMap();
    await caller.settings.updateGeneralMap({ centerLatitude: -27.0976, centerLongitude: -48.9104, defaultZoom: 13, mapType: "roadmap", trafficEnabled: true, autoFitEnabled: true, fallbackMode: "automatic" });

    expect(mocks.assertSuperAdministrator).toHaveBeenCalledTimes(2);
    expect(mocks.updateGeneralMapSettings).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 901, fallbackMode: "automatic" }), expect.objectContaining({ session: expect.objectContaining(fixture.identity) }));
  });

  it("exige escopo global para listar e organização, sessão e permissão para confirmar uma prévia externa", async () => {
    const fixture = await signedFixture();
    const caller = appRouter.createCaller(context(true, fixture.cookie));

    await expect(caller.integrations.externalReviews.list()).resolves.toEqual([{ review: { id: 77, status: "pendente" }, workflowName: "ALRT" }]);
    await expect(caller.integrations.externalReviews.confirm({ reviewId: 77 })).resolves.toEqual({ reviewId: 77, incident: { id: 88, code: "HML-88" } });

    expect(mocks.assertGlobalPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 901 }), "integrations.view");
    expect(mocks.assertPermission.mock.calls.map(([, permission]) => permission)).toEqual(["occurrences.create"]);
    expect(mocks.requireActiveTenant).toHaveBeenCalledTimes(1);
    expect(mocks.assertOrganizationPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 901 }), "occurrences.create", 11);
    expect(mocks.confirmExternalIncidentReview).toHaveBeenCalledWith({ reviewId: 77, actorUserId: 901, organizationId: 11 }, {
      expectedActor: { role: "admin", operationalRole: "administrador", teamId: null },
      session: { ...fixture.identity, kind: "local" },
    });
  });

  it("nega prévias externas sem escopo global, organização integral ou sessão válida antes do escritor", async () => {
    mocks.assertGlobalPermission.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    const fixture = await signedFixture();
    const caller = appRouter.createCaller(context(true, fixture.cookie));
    await expect(caller.integrations.externalReviews.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.listExternalIncidentReviews).not.toHaveBeenCalled();

    mocks.assertOrganizationPermission.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    await expect(caller.integrations.externalReviews.confirm({ reviewId: 77 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(context()).integrations.externalReviews.confirm({ reviewId: 77 })).rejects.toThrow("Sessão de operação inválida");
    expect(mocks.confirmExternalIncidentReview).not.toHaveBeenCalled();
  });

  it("restringe a consulta de reconciliação de fotos ao Super Administrador", async () => {
    const caller = appRouter.createCaller(context());
    mocks.assertSuperAdministrator.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    await expect(caller.settings.profilePhotoRecovery({ page: 1, pageSize: 25 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.listProfilePhotoReconciliationCandidates).not.toHaveBeenCalled();
    await expect(caller.settings.profilePhotoRecovery({ page: 1, pageSize: 25 })).resolves.toEqual({ rows: [], total: 0 });
    expect(mocks.listProfilePhotoReconciliationCandidates).toHaveBeenCalledWith({ page: 1, pageSize: 25 });
  });

  it("bloqueia toda procedure operacional para uma conta inativa antes de qualquer consulta", async () => {
    await expect(appRouter.createCaller(context(false)).dashboard.summary()).rejects.toMatchObject({ code: "FORBIDDEN", message: "Usuário operacional inativo." } satisfies Partial<TRPCError>);
    expect(mocks.getDashboardData).not.toHaveBeenCalled();
  });
});
