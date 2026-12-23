import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  allowed: true,
  assertPermission: vi.fn(),
  assertOrganizationPermission: vi.fn(),
  requireOperationalSessionIdentity: vi.fn(),
  requireActiveTenant: vi.fn(),
  listIntegrationEventCatalog: vi.fn(),
  listSimulatedWorkflowsForTenant: vi.fn(),
  getSimulatedWorkflowForTenant: vi.fn(),
  createSimulatedWorkflowForTenant: vi.fn(),
  updateSimulatedWorkflowForTenant: vi.fn(),
  setSimulatedWorkflowActive: vi.fn(),
  deleteSimulatedWorkflowForTenant: vi.fn(),
  listSimulatedWorkflowExecutionsForTenant: vi.fn(),
  getSimulatedWorkflowExecutionForTenant: vi.fn(),
  executeSimulatedWorkflow: vi.fn(),
  retrySimulatedWorkflowExecution: vi.fn(),
}));

vi.mock("./accessControl", async importOriginal => ({
  ...(await importOriginal<typeof import("./accessControl")>()),
  assertPermission: mocks.assertPermission,
  assertOrganizationPermission: mocks.assertOrganizationPermission,
}));
vi.mock("./localAuth", async importOriginal => ({
  ...(await importOriginal<typeof import("./localAuth")>()),
  requireOperationalSessionIdentity: mocks.requireOperationalSessionIdentity,
}));

vi.mock("./tenantOperational", async importOriginal => ({
  ...(await importOriginal<typeof import("./tenantOperational")>()),
  requireActiveTenant: mocks.requireActiveTenant,
}));

vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  listIntegrationEventCatalog: mocks.listIntegrationEventCatalog,
  listSimulatedWorkflowsForTenant: mocks.listSimulatedWorkflowsForTenant,
  getSimulatedWorkflowForTenant: mocks.getSimulatedWorkflowForTenant,
  createSimulatedWorkflowForTenant: mocks.createSimulatedWorkflowForTenant,
  updateSimulatedWorkflowForTenant: mocks.updateSimulatedWorkflowForTenant,
  setSimulatedWorkflowActive: mocks.setSimulatedWorkflowActive,
  deleteSimulatedWorkflowForTenant: mocks.deleteSimulatedWorkflowForTenant,
  listSimulatedWorkflowExecutionsForTenant: mocks.listSimulatedWorkflowExecutionsForTenant,
  getSimulatedWorkflowExecutionForTenant: mocks.getSimulatedWorkflowExecutionForTenant,
  executeSimulatedWorkflow: mocks.executeSimulatedWorkflow,
  retrySimulatedWorkflowExecution: mocks.retrySimulatedWorkflowExecution,
}));

import { appRouter } from "./routers";

function context(): TrpcContext {
  return {
    user: {
      id: 7,
      openId: "workflow-test-user",
      name: "Usuário de Teste",
      email: "workflow@example.com",
      loginMethod: "test",
      role: "admin",
      operationalRole: "administrador",
      teamId: null,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: { headers: {}, protocol: "https" } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("procedures de Integrações & Workflows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.allowed = true;
    mocks.assertPermission.mockImplementation(async () => {
      if (!mocks.allowed) throw new TRPCError({ code: "FORBIDDEN" });
    });
    mocks.assertOrganizationPermission.mockImplementation(async () => {
      if (!mocks.allowed) throw new TRPCError({ code: "FORBIDDEN" });
    });
    mocks.requireOperationalSessionIdentity.mockResolvedValue({ userId: 7, jti: "a".repeat(64), expiresAt: new Date("2099-01-01T00:00:00Z") });
    mocks.requireActiveTenant.mockResolvedValue(10);
    mocks.listIntegrationEventCatalog.mockResolvedValue([]);
    mocks.listSimulatedWorkflowsForTenant.mockResolvedValue([]);
    mocks.getSimulatedWorkflowForTenant.mockResolvedValue({ workflow: { id: 1 }, versions: [] });
    mocks.createSimulatedWorkflowForTenant.mockResolvedValue({ id: 1, versionId: 1 });
    mocks.updateSimulatedWorkflowForTenant.mockResolvedValue({ id: 1, versionId: 2, version: 2 });
    mocks.setSimulatedWorkflowActive.mockResolvedValue(undefined);
    mocks.deleteSimulatedWorkflowForTenant.mockResolvedValue(undefined);
    mocks.listSimulatedWorkflowExecutionsForTenant.mockResolvedValue([]);
    mocks.getSimulatedWorkflowExecutionForTenant.mockResolvedValue({ execution: { id: 9, mode: "simulacao" }, steps: [], logs: [] });
    mocks.executeSimulatedWorkflow.mockResolvedValue({ executionId: 9, status: "concluida", attempts: 1 });
    mocks.retrySimulatedWorkflowExecution.mockResolvedValue({ executionId: 10, status: "concluida", attempts: 1 });
  });

  it("protege o catálogo de eventos com integrations.view", async () => {
    const catalogEntry = {
      id: 9,
      code: "occurrence.created",
      source: "AXE Dispatch interno",
      description: "Contrato previsto para criação de ocorrência.",
      payloadSchema: { type: "object", required: ["id", "code"] },
      examplePayload: null,
      version: "v1",
      active: false,
      createdAt: new Date("2026-08-20T00:00:00.000Z"),
      updatedAt: new Date("2026-08-20T00:00:00.000Z"),
    };
    mocks.listIntegrationEventCatalog.mockResolvedValue([catalogEntry]);
    const result = await appRouter.createCaller(context()).integrations.events();

    expect(mocks.assertPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), "integrations.view");
    expect(mocks.listIntegrationEventCatalog).toHaveBeenCalledOnce();
    expect(result).toEqual([expect.objectContaining({ code: "occurrence.created", source: "AXE Dispatch interno", version: "v1", payloadSchema: { type: "object", required: ["id", "code"] } })]);
  });

  it("aplica permissão e tenant ativo a cada ação de workflow", async () => {
    const ctx = context();
    const caller = appRouter.createCaller(ctx);

    await caller.workflows.list();
    await caller.workflows.get({ workflowId: 1 });
    await caller.workflows.create({ name: "Fluxo de teste", description: null });
    await caller.workflows.update({ workflowId: 1, name: "Fluxo revisado", description: null, changeSummary: null });
    await caller.workflows.setActive({ workflowId: 1, active: true });
    await caller.workflows.delete({ workflowId: 1 });
    await caller.workflows.executions({ workflowId: 1 });
    await caller.workflows.execution({ executionId: 9 });
    await caller.workflows.execute({ workflowId: 1 });
    await caller.workflows.retryExecution({ executionId: 9 });

    expect(mocks.assertPermission.mock.calls.map(([, permission]) => permission)).toEqual([
      "workflow.view",
      "workflow.view",
      "workflow.create",
      "workflow.edit",
      "workflow.activate",
      "workflow.delete",
      "logs.view",
      "logs.view",
      "workflow.execute",
      "workflow.execute",
    ]);
    expect(mocks.requireActiveTenant).toHaveBeenCalledTimes(10);
    expect(mocks.assertOrganizationPermission).toHaveBeenCalledTimes(10);
    expect(mocks.requireOperationalSessionIdentity).toHaveBeenCalledTimes(6);
    const auth = { expectedActor: { role: "admin", operationalRole: "administrador", teamId: null },
      session: { userId: 7, jti: "a".repeat(64), expiresAt: new Date("2099-01-01T00:00:00Z") } };
    expect(mocks.requireActiveTenant).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), ctx.req);
    expect(mocks.listSimulatedWorkflowsForTenant).toHaveBeenCalledWith(10);
    expect(mocks.getSimulatedWorkflowForTenant).toHaveBeenCalledWith(1, 10);
    expect(mocks.createSimulatedWorkflowForTenant).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 10, actorUserId: 7 }), auth);
    expect(mocks.updateSimulatedWorkflowForTenant).toHaveBeenCalledWith(expect.objectContaining({ workflowId: 1, organizationId: 10, actorUserId: 7 }), auth);
    expect(mocks.setSimulatedWorkflowActive).toHaveBeenCalledWith({ workflowId: 1, active: true, organizationId: 10, actorUserId: 7 }, auth);
    expect(mocks.deleteSimulatedWorkflowForTenant).toHaveBeenCalledWith({ workflowId: 1, organizationId: 10, actorUserId: 7 }, auth);
    expect(mocks.listSimulatedWorkflowExecutionsForTenant).toHaveBeenCalledWith(10, { workflowId: 1 });
    expect(mocks.getSimulatedWorkflowExecutionForTenant).toHaveBeenCalledWith(9, 10);
    expect(mocks.executeSimulatedWorkflow).toHaveBeenCalledWith(expect.objectContaining({ workflowId: 1, organizationId: 10, actorUserId: 7 }), auth);
    expect(mocks.retrySimulatedWorkflowExecution).toHaveBeenCalledWith({ executionId: 9, organizationId: 10, actorUserId: 7 }, auth);
  });

  it("nega a consulta quando a autorização de integrações falha", async () => {
    mocks.allowed = false;

    await expect(appRouter.createCaller(context()).integrations.events()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.listIntegrationEventCatalog).not.toHaveBeenCalled();
  });
});
