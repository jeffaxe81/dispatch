import { describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../_core/context";
import { createWorkflowSlaOperationalRouter } from "./workflowSlaOperationalRouter";

function context(): TrpcContext {
  return {
    user: {
      id: 77,
      openId: "sla-viewer",
      name: "Supervisor SLA",
      email: "sla@example.com",
      loginMethod: "test",
      role: "user",
      operationalRole: "supervisor",
      teamId: null,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: { headers: { "x-organization-id": "9" }, protocol: "https" } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

function deps() {
  return {
    assertPermission: vi.fn(async () => undefined),
    requireActiveTenant: vi.fn(async () => 9),
    list: vi.fn(async () => [{
      intentId: 11,
      taskId: 21,
      organizationId: 9,
      eventKind: "reminder" as const,
      deliveryStatus: "pending" as const,
      taskStatus: "open" as const,
      assigneeUserId: 77,
      scheduledAt: "2026-10-21T20:15:00.000Z",
      correlationId: "corr-11",
      attempts: 0,
      minutesFromNow: 15,
      timing: "future" as const,
      leaseExpiresAtMs: null,
      nextAttemptAtMs: null,
    }]),
    snapshot: vi.fn(async () => ({
      pending: 1, leased: 0, deadLetter: 0, expiredLeases: 0,
      waitingRetries: 0, overdue: 0, maxLagMinutes: 0,
      generatedAt: "2026-10-21T20:00:00.000Z",
    })),
    now: vi.fn(() => "2026-10-21T20:00:00.000Z"),
  };
}

describe("D-012J — SLA operational router", () => {
  it("resolve permissão, tenant e relógio no servidor", async () => {
    const d = deps();
    const caller = createWorkflowSlaOperationalRouter(d).createCaller(context());
    expect(await caller.list({ limit: 20 })).toEqual([expect.objectContaining({ intentId: 11, minutesFromNow: 15 })]);

    expect(d.assertPermission).toHaveBeenCalledWith(
      expect.objectContaining({ id: 77 }),
      "workflow_tasks.view",
    );
    expect(d.requireActiveTenant).toHaveBeenCalledWith(
      expect.objectContaining({ id: 77 }),
      expect.objectContaining({ headers: expect.any(Object) }),
    );
    expect(d.list).toHaveBeenCalledWith({
      organizationId: 9,
      limit: 20,
      now: "2026-10-21T20:00:00.000Z",
    });
  });

  it("rejeita organizationId controlado pelo cliente", async () => {
    const d = deps();
    const caller = createWorkflowSlaOperationalRouter(d).createCaller(context());
    await expect(caller.list({ limit: 20, organizationId: 999 } as never)).rejects.toThrow();
    expect(d.list).not.toHaveBeenCalled();
  });

  it("expõe snapshot J3 com o mesmo gate de permissão e tenant do servidor", async () => {
    const d = deps();
    const caller = createWorkflowSlaOperationalRouter(d).createCaller(context());
    expect(await caller.snapshot()).toMatchObject({ pending: 1, generatedAt: "2026-10-21T20:00:00.000Z" });
    expect(d.assertPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 77 }), "workflow_tasks.view");
    expect(d.snapshot).toHaveBeenCalledWith({ organizationId: 9, now: "2026-10-21T20:00:00.000Z" });
  });

  it("recusa snapshot sem permissão ou para usuário inativo", async () => {
    const denied = deps();
    denied.assertPermission.mockRejectedValueOnce(new Error("negado"));
    await expect(createWorkflowSlaOperationalRouter(denied).createCaller(context()).snapshot()).rejects.toThrow();
    expect(denied.snapshot).not.toHaveBeenCalled();
    const inactive = deps();
    const ctx = context();
    ctx.user = { ...ctx.user!, active: false };
    await expect(createWorkflowSlaOperationalRouter(inactive).createCaller(ctx).snapshot())
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(inactive.snapshot).not.toHaveBeenCalled();
  });
});
