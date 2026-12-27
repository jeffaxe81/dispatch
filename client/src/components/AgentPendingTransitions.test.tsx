// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_OFFLINE_TTL_MS } from "@/lib/agentOffline";
import { loadPendingTransitions, queuePendingTransition } from "@/lib/agentPendingTransitions";
import { AgentPendingTransitions } from "./AgentPendingTransitions";

const scope = { userId: 8, organizationId: 2, teamId: 4 };
const initial = {
  incidentId: 12, code: "OCO-12", expectedStatus: "em_atendimento" as const,
  expectedStatusRevision: 3, nextStatus: "pausada" as const, note: "Registro anterior",
};
const replacement = { ...initial, note: "Novo registro de campo" };

function show(onSend: React.ComponentProps<typeof AgentPendingTransitions>["onSend"]) {
  return render(<AgentPendingTransitions scope={scope} version={0} canSend
    incidents={[{ id: 12, status: initial.expectedStatus, statusRevision: 3 }]} onSend={onSend}/>);
}

function replaceExpired() {
  vi.mocked(Date.now).mockReturnValue(1_000 + AGENT_OFFLINE_TTL_MS);
  queuePendingTransition(window.sessionStorage, scope, replacement);
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(1_000);
  queuePendingTransition(window.sessionStorage, scope, initial);
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("identidade da pendência offline da ocorrência", () => {
  it("não envia uma versão expirada substituída desde a renderização", async () => {
    const send = vi.fn(async () => {});
    show(send);
    replaceExpired();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText(/Novo registro de campo/)).toBeTruthy();
  });

  it("não remove a nova pendência ao receber a confirmação de um envio anterior", async () => {
    let finish!: () => void;
    const send = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    show(send);
    fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" }));
    expect(send).toHaveBeenCalledOnce();
    replaceExpired();
    await act(async () => finish());
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([
      { ...replacement, createdAt: Date.now() },
    ]);
    expect(screen.getByText(/Novo registro de campo/)).toBeTruthy();
  });

  it("descartar uma versão antiga não apaga a versão atual", () => {
    show(vi.fn(async () => {}));
    replaceExpired();
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(loadPendingTransitions(window.sessionStorage, scope)).toHaveLength(1);
    expect(screen.getByText(/Novo registro de campo/)).toBeTruthy();
  });

  it("remove a mesma pendência após confirmação, sem reenviar", async () => {
    const send = vi.fn(async () => {});
    show(send);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));
    expect(send).toHaveBeenCalledOnce();
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([]);
  });
});
