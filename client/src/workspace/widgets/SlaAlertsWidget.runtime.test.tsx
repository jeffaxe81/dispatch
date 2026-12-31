// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    workflowSlaOperational: {
      list: {
        useQuery: vi.fn(() => ({
          isLoading: false,
          error: null,
          data: [{
            intentId: 11,
            taskId: 21,
            organizationId: 9,
            eventKind: "reminder",
            deliveryStatus: "pending",
            taskStatus: "open",
            assigneeUserId: 77,
            scheduledAt: "2026-10-21T20:15:00.000Z",
            correlationId: "corr-11",
            attempts: 0,
            minutesFromNow: 15,
            timing: "future",
          }],
        })),
      },
      snapshot: {
        useQuery: vi.fn(() => ({
          isLoading: false,
          error: null,
          data: {
            pending: 2, leased: 1, deadLetter: 0, expiredLeases: 0,
            waitingRetries: 0, overdue: 3, maxLagMinutes: 42,
          },
        })),
      },
    },
  },
}));

import { SlaAlertsWidget } from "./SlaAlertsWidget";

describe("D-012J SlaAlertsWidget runtime", () => {
  beforeEach(() => {
    window.localStorage.clear();
    const list = (globalThis as unknown as { __slaList?: ReturnType<typeof vi.fn> }).__slaList;
    void list;
  });

  it("consome o read model SLA do Workflow em vez da idade da ocorrência", () => {
    render(<SlaAlertsWidget widget={{ id: "sla", type: "sla_alerts", title: "SLA", settings: {} } as never} />);
    expect(screen.getByText(/tarefa #21/i)).toBeTruthy();
    expect(screen.getByText(/lembrete/i)).toBeTruthy();
    expect(screen.getByText(/em 15 min/i)).toBeTruthy();
    // Tenant-wide counters come from the aggregate snapshot, not the page.
    const snap = screen.getByTestId("sla-snapshot").textContent ?? "";
    expect(snap).toContain("Pendentes2");
    expect(snap).toContain("Vencidos3");
    expect(snap).toContain("Maior atraso (min)42");
  });
});

describe("D-012J #130 SlaAlertsWidget refresh policy", () => {
  it("follows the shared refresh interval and exposes manual refresh", async () => {
    window.localStorage.clear();
    const trpc = (await import("@/lib/trpc")).trpc as unknown as {
      workflowSlaOperational: { list: { useQuery: ReturnType<typeof vi.fn> }; snapshot: { useQuery: ReturnType<typeof vi.fn> } };
    };
    const refetch = vi.fn(async () => ({ data: [] }));
    const refetchSnapshot = vi.fn(async () => ({ data: null }));
    trpc.workflowSlaOperational.list.useQuery.mockClear();
    trpc.workflowSlaOperational.snapshot.useQuery.mockClear();
    trpc.workflowSlaOperational.list.useQuery.mockReturnValue({
      isLoading: false, error: null, data: [], isFetching: false, refetch,
    });
    trpc.workflowSlaOperational.snapshot.useQuery.mockReturnValue({
      isLoading: false, error: null, data: null, isFetching: false, refetch: refetchSnapshot,
    });
    // Same refresh policy as the other operational pages (shared preference).
    window.localStorage.setItem("dispatch.refresh-interval-ms", "10000");
    render(<SlaAlertsWidget widget={{ id: "sla", type: "sla_alerts", title: "SLA", settings: { riskMinutes: 15 } } as never} />);
    // Legacy settings ignored, limit 50, automatic refresh every 10 s.
    expect(trpc.workflowSlaOperational.list.useQuery).toHaveBeenCalledWith({ limit: 50 }, { refetchInterval: 10_000 });
    expect(trpc.workflowSlaOperational.snapshot.useQuery).toHaveBeenCalledWith(undefined, { refetchInterval: 10_000 });
    fireEvent.click(screen.getByLabelText("Atualizar dados agora"));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(refetchSnapshot).toHaveBeenCalledTimes(1);

    window.localStorage.setItem("dispatch.refresh-interval-ms", "0");
    render(<SlaAlertsWidget widget={{ id: "sla-2", type: "sla_alerts", title: "SLA", settings: { limit: 20 } } as never} />);
    expect(trpc.workflowSlaOperational.list.useQuery).toHaveBeenCalledWith({ limit: 20 }, { refetchInterval: false });
  });
  it("não apresenta contadores antigos como atuais quando o snapshot falha", async () => {
    const trpc = (await import("@/lib/trpc")).trpc as unknown as {
      workflowSlaOperational: { list: { useQuery: ReturnType<typeof vi.fn> }; snapshot: { useQuery: ReturnType<typeof vi.fn> } };
    };
    trpc.workflowSlaOperational.list.useQuery.mockReturnValue({
      isLoading: false, error: null, data: [], isFetching: false, refetch: vi.fn(),
    });
    trpc.workflowSlaOperational.snapshot.useQuery.mockReturnValue({
      isLoading: false, error: new Error("snapshot unavailable"), isFetching: false, refetch: vi.fn(),
      data: { pending: 12, leased: 1, deadLetter: 0, expiredLeases: 0, waitingRetries: 0, overdue: 3, maxLagMinutes: 42 },
    });
    render(<SlaAlertsWidget widget={{ id: "sla-error", type: "sla_alerts", title: "SLA", settings: {} } as never} />);
    expect(screen.queryByTestId("sla-snapshot")).toBeNull();
    expect(screen.getByText(/indicadores SLA indisponíveis/i)).toBeTruthy();
  });

  it("bloqueia atualização simultânea e não confirma sucesso se o snapshot falhar", async () => {
    const trpc = (await import("@/lib/trpc")).trpc as unknown as {
      workflowSlaOperational: { list: { useQuery: ReturnType<typeof vi.fn> }; snapshot: { useQuery: ReturnType<typeof vi.fn> } };
    };
    const refetch = vi.fn(async () => ({ data: [], error: null }));
    const refetchSnapshot = vi.fn(async () => ({ error: new Error("snapshot unavailable") }));
    trpc.workflowSlaOperational.list.useQuery.mockReturnValue({
      isLoading: false, error: null, data: [], isFetching: false, refetch,
    });
    const snapshot = { isLoading: false, error: null, data: null, isFetching: true, refetch: refetchSnapshot };
    trpc.workflowSlaOperational.snapshot.useQuery.mockReturnValue(snapshot);
    const widget = { id: "sla-refresh", type: "sla_alerts", title: "SLA", settings: {} } as never;
    const view = render(<SlaAlertsWidget widget={widget} />);
    expect(screen.getByLabelText("Atualizar dados agora").hasAttribute("disabled")).toBe(true);
    trpc.workflowSlaOperational.snapshot.useQuery.mockReturnValue({ ...snapshot, isFetching: false });
    view.rerender(<SlaAlertsWidget widget={widget} />);
    fireEvent.click(screen.getByLabelText("Atualizar dados agora"));
    await waitFor(() => expect(screen.getByText(/não foi possível atualizar/i)).toBeTruthy());
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetchSnapshot).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Atualizado agora")).toBeNull();
  });
});
