import { describe, expect, it, vi } from "vitest";
import { createWorkflowSlaOperationalReadModel, type WorkflowSlaOperationalReadStore } from "./workflowSlaOperationalReadModel";

function store(): WorkflowSlaOperationalReadStore {
  return {
    list: vi.fn(async () => [
      {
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
        leaseExpiresAtMs: null,
        nextAttemptAtMs: Date.parse("2026-10-21T20:05:00.000Z"),
      },
      {
        intentId: 12,
        taskId: 22,
        organizationId: 9,
        eventKind: "overdue" as const,
        deliveryStatus: "dead_letter" as const,
        taskStatus: "in_progress" as const,
        assigneeUserId: null,
        scheduledAt: "2026-10-21T19:45:00.000Z",
        correlationId: "corr-12",
        attempts: 3,
        leaseExpiresAtMs: Date.parse("2026-10-21T19:59:00.000Z"),
        nextAttemptAtMs: null,
      },
    ]),
    snapshot: vi.fn(async () => ({
      pending: 1, leased: 0, deadLetter: 1, expiredLeases: 0,
      waitingRetries: 1, overdue: 1, maxLagMinutes: 15,
    })),
  };
}

describe("D-012J — SLA operational read model", () => {
  it("calcula tempo pelo relógio do servidor e preserva dados SLA reais", async () => {
    const persistence = store();
    const result = await createWorkflowSlaOperationalReadModel(persistence).list({
      organizationId: 9,
      limit: 20,
      now: "2026-10-21T20:00:00.000Z",
    });

    expect(persistence.list).toHaveBeenCalledWith({
      organizationId: 9,
      limit: 20,
      now: "2026-10-21T20:00:00.000Z",
    });
    expect(result).toEqual([
      expect.objectContaining({ intentId: 11, eventKind: "reminder", minutesFromNow: 15, timing: "future" }),
      expect.objectContaining({ intentId: 12, deliveryStatus: "dead_letter", minutesFromNow: -15, timing: "due" }),
    ]);
  });

  it("falha fechado para tenant, limite ou relógio inválidos antes da persistência", async () => {
    const persistence = store();
    const service = createWorkflowSlaOperationalReadModel(persistence);
    await expect(service.list({ organizationId: 0, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/organization/i);
    await expect(service.list({ organizationId: 9, limit: 101, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/limite/i);
    await expect(service.list({ organizationId: 9, now: "2026-10-21 20:00:00" })).rejects.toThrow(/UTC/i);
    expect(persistence.list).not.toHaveBeenCalled();
  });

  it("rejeita linhas fora do tenant ou com estado não operacional", async () => {
    const persistence = store();
    persistence.list = vi.fn(async () => [{
      intentId: 13,
      taskId: 23,
      organizationId: 10,
      eventKind: "overdue",
      deliveryStatus: "pending",
      taskStatus: "open",
      assigneeUserId: null,
      scheduledAt: "2026-10-21T19:00:00.000Z",
      correlationId: "corr-13",
      attempts: 0,
      leaseExpiresAtMs: null,
      nextAttemptAtMs: null,
    }]);
    await expect(createWorkflowSlaOperationalReadModel(persistence).list({
      organizationId: 9,
      now: "2026-10-21T20:00:00.000Z",
    })).rejects.toThrow(/tenant|escopo/i);
  });
});

describe("D-012J J3 — SLA operational snapshot", () => {
  it("returns tenant-wide counters with the server clock", async () => {
    const persistence = store();
    const snapshot = await createWorkflowSlaOperationalReadModel(persistence).snapshot({
      organizationId: 9,
      now: "2026-10-21T20:00:00.000Z",
    });
    expect(snapshot).toEqual({
      pending: 1, leased: 0, deadLetter: 1, expiredLeases: 0,
      waitingRetries: 1, overdue: 1, maxLagMinutes: 15,
      generatedAt: "2026-10-21T20:00:00.000Z",
    });
    expect(persistence.snapshot).toHaveBeenCalledWith({ organizationId: 9, now: "2026-10-21T20:00:00.000Z" });
  });

  it("fails closed on invalid tenant, clock or negative counters", async () => {
    const persistence = store();
    const model = createWorkflowSlaOperationalReadModel(persistence);
    await expect(model.snapshot({ organizationId: 0, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/organizationId/);
    await expect(model.snapshot({ organizationId: 9, now: "2026-10-21T20:00:00Z" })).rejects.toThrow(/UTC/);
    vi.mocked(persistence.snapshot).mockResolvedValueOnce({
      pending: -1, leased: 0, deadLetter: 0, expiredLeases: 0,
      waitingRetries: 0, overdue: 0, maxLagMinutes: 0,
    });
    await expect(model.snapshot({ organizationId: 9, now: "2026-10-21T20:00:00.000Z" }))
      .rejects.toThrow(/Métrica SLA inválida: pending/);
  });

  it("rejects invalid lease and retry timestamps in list rows", async () => {
    const persistence = store();
    vi.mocked(persistence.list).mockResolvedValueOnce([{
      intentId: 11, taskId: 21, organizationId: 9,
      eventKind: "reminder", deliveryStatus: "leased", taskStatus: "open",
      assigneeUserId: null, scheduledAt: "2026-10-21T20:15:00.000Z",
      correlationId: "corr-11", attempts: 1,
      leaseExpiresAtMs: -5, nextAttemptAtMs: null,
    }]);
    await expect(createWorkflowSlaOperationalReadModel(persistence).list({
      organizationId: 9, limit: 20, now: "2026-10-21T20:00:00.000Z",
    })).rejects.toThrow(/leaseExpiresAtMs/);
  });
});
