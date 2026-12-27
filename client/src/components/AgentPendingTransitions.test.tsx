// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_OFFLINE_TTL_MS } from "@/lib/agentOffline";
import { loadPendingTransitions, queuePendingTransition, type ServerIncidentSnapshot } from "@/lib/agentPendingTransitions";
import { AgentPendingTransitions } from "./AgentPendingTransitions";

const scope = { userId: 8, organizationId: 2, teamId: 4 };
const initial = {
  incidentId: 12,
  code: "OCO-12",
  expectedStatus: "em_atendimento" as const,
  expectedStatusRevision: 3,
  expectedResponsibleAgentId: 8,
  nextStatus: "pausada" as const,
  note: "Registro anterior",
};
const replacement = { ...initial, note: "Novo registro de campo" };
const readyServer: ServerIncidentSnapshot = {
  id: 12,
  code: "OCO-12",
  status: "em_atendimento",
  statusRevision: 3,
  responsibleAgentId: 8,
  assignedTeamId: 4,
};

function show(
  onSend: React.ComponentProps<typeof AgentPendingTransitions>["onSend"],
  extra?: Partial<React.ComponentProps<typeof AgentPendingTransitions>>,
) {
  return render(
    <AgentPendingTransitions
      scope={scope}
      version={0}
      canSend
      incidents={[readyServer]}
      onSend={onSend}
      {...extra}
    />,
  );
}

function replaceExpired() {
  vi.mocked(Date.now).mockReturnValue(1_000 + AGENT_OFFLINE_TTL_MS);
  return queuePendingTransition(window.sessionStorage, scope, replacement);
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

describe("identidade da pendência offline da ocorrência (#320)", () => {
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
    const next = replaceExpired();
    await act(async () => finish());
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([next]);
    expect(screen.getByText(/Novo registro de campo/)).toBeTruthy();
  });

  it("descartar uma versão antiga não apaga a versão atual", () => {
    show(vi.fn(async () => {}));
    const next = replaceExpired();
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([next]);
    expect(screen.getByText(/Novo registro de campo/)).toBeTruthy();
  });

  it("remove a mesma pendência após confirmação, sem reenviar", async () => {
    const send = vi.fn(async () => ({ ...readyServer, status: "pausada", statusRevision: 4 }));
    show(send);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));
    expect(send).toHaveBeenCalledOnce();
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([]);
  });
});

describe("reconciliação offline de revisões e redistribuição ABA (#326)", () => {
  it("bloqueia envio de pendência local com revisão antiga (ABA) e preserva o conflito determinístico", async () => {
    const send = vi.fn(async () => {});
    const reconcile = vi.fn(async () => [{ ...readyServer, status: "em_atendimento", statusRevision: 5 }]);
    show(send, { onReconcile: reconcile });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));

    expect(reconcile).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    const stored = loadPendingTransitions(window.sessionStorage, scope);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.note).toBe("Registro anterior");
    expect(stored[0]!.conflict).toMatchObject({ reason: "aba_revision_mismatch", serverRevision: 5, serverStatus: "em_atendimento" });
    expect(screen.getByRole("alert").textContent).toMatch(/ciclo ABA/i);
  });

  it("detecta ocorrência redistribuída para outro agente antes do envio e impede envio e exclusão", async () => {
    const send = vi.fn(async () => {});
    const reconcile = vi.fn(async () => [{ ...readyServer, status: "pausada", statusRevision: 4, responsibleAgentId: 99 }]);
    show(send, { onReconcile: reconcile });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));

    expect(reconcile).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    const stored = loadPendingTransitions(window.sessionStorage, scope);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.conflict).toMatchObject({ reason: "redistributed", serverResponsibleAgentId: 99, serverRevision: 4 });
    expect(screen.getByRole("alert").textContent).toMatch(/redistribuída/i);
  });

  it("bloqueia envio quando a ocorrência foi alterada no servidor e preserva todos os dados locais", async () => {
    const send = vi.fn(async () => {});
    const reconcile = vi.fn(async () => [{ ...readyServer, status: "concluida", statusRevision: 4 }]);
    show(send, { onReconcile: reconcile });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));

    expect(send).not.toHaveBeenCalled();
    const stored = loadPendingTransitions(window.sessionStorage, scope);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      incidentId: 12,
      code: "OCO-12",
      expectedStatus: "em_atendimento",
      expectedStatusRevision: 3,
      nextStatus: "pausada",
      note: "Registro anterior",
      conflict: { reason: "status_changed", serverStatus: "concluida", serverRevision: 4 },
    });
  });

  it("timeout e resposta tardia não confirmam nem removem pendência; retry reconcilia de forma idempotente", async () => {
    vi.useFakeTimers();
    try {
      let resolveLate!: (value: ServerIncidentSnapshot) => void;
      const send = vi.fn(() => new Promise<ServerIncidentSnapshot>(resolve => { resolveLate = resolve; }));
      let serverState: ServerIncidentSnapshot = readyServer;
      const reconcile = vi.fn(async () => [serverState]);

      show(send, { onReconcile: reconcile, sendTimeoutMs: 50 });

      fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" }));
      await act(async () => { await Promise.resolve(); });
      expect(send).toHaveBeenCalledTimes(1);

      // Timeout dispara antes da resposta tardia
      await act(async () => { vi.advanceTimersByTime(60); });
      expect(loadPendingTransitions(window.sessionStorage, scope)).toHaveLength(1);
      expect(screen.getByRole("alert").textContent).toMatch(/Tempo limite excedido/i);

      // Resposta tardia chega após timeout: não pode confirmar nem apagar a pendência
      await act(async () => {
        resolveLate({ ...readyServer, status: "pausada", statusRevision: 4 });
        await Promise.resolve();
      });
      expect(loadPendingTransitions(window.sessionStorage, scope)).toHaveLength(1);

      // Retry descobre que o servidor já avançou exatamente para rev 4 (applied): evita envio duplicado!
      serverState = { ...readyServer, status: "pausada", statusRevision: 4 };
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));
      expect(send).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert").textContent).toMatch(/Envio duplicado evitado/i);
      expect(loadPendingTransitions(window.sessionStorage, scope)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejeita resposta de confirmação com revisão/agente incompatível e preserva a pendência em conflito", async () => {
    const send = vi.fn(async () => ({ ...readyServer, status: "pausada", statusRevision: 6, responsibleAgentId: 99 }));
    show(send);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" })));

    expect(send).toHaveBeenCalledOnce();
    const stored = loadPendingTransitions(window.sessionStorage, scope);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.conflict).toMatchObject({ reason: "revision_mismatch", serverRevision: 6, serverResponsibleAgentId: 99 });
    expect(screen.getByRole("alert").textContent).toMatch(/inconsistente/i);
  });

  it("mantém idempotência sob clique duplo rápido sem duplicar comandos", async () => {
    let finish!: (value: ServerIncidentSnapshot) => void;
    const send = vi.fn(() => new Promise<ServerIncidentSnapshot>(resolve => { finish = resolve; }));
    show(send);

    const button = screen.getByRole("button", { name: "Enviar pendência" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => finish({ ...readyServer, status: "pausada", statusRevision: 4 }));
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([]);
  });

  it("protege concorrência entre envio e reconciliação (substituição durante pre-check e conflito concorrente durante envio)", async () => {
    // Subcaso A: pendência é substituída enquanto onReconcile está em andamento
    let finishReconcile!: (rows: ServerIncidentSnapshot[]) => void;
    const reconcile = vi.fn(() => new Promise<ServerIncidentSnapshot[]>(resolve => { finishReconcile = resolve; }));
    const send = vi.fn(async () => {});
    const view = show(send, { onReconcile: reconcile });

    fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" }));
    expect(reconcile).toHaveBeenCalledOnce();
    // Enquanto o envio/reconciliação está ativo, clicar novamente em reconciliar ou descartar não opera concorrentemente
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(loadPendingTransitions(window.sessionStorage, scope)).toHaveLength(1);

    const replaced = replaceExpired();
    await act(async () => finishReconcile([readyServer]));
    expect(send).not.toHaveBeenCalled();
    expect(loadPendingTransitions(window.sessionStorage, scope)).toEqual([replaced]);

    // Subcaso B: conflito chega via prop incidents enquanto onSend (sem confirmação estruturada) está em voo
    let finishVoidSend!: () => void;
    const voidSend = vi.fn(() => new Promise<void>(resolve => { finishVoidSend = resolve; }));
    view.rerender(
      <AgentPendingTransitions
        scope={scope}
        version={1}
        canSend
        incidents={[readyServer]}
        onSend={voidSend}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Enviar pendência" }));
    expect(voidSend).toHaveBeenCalledOnce();

    // Atualização concorrente indica redistribuição no servidor enquanto envio estava em voo
    view.rerender(
      <AgentPendingTransitions
        scope={scope}
        version={1}
        canSend
        incidents={[{ ...readyServer, statusRevision: 5, responsibleAgentId: 99 }]}
        onSend={voidSend}
      />,
    );

    await act(async () => finishVoidSend());
    const remaining = loadPendingTransitions(window.sessionStorage, scope);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(replaced.id);
    expect(remaining[0]!.conflict).toMatchObject({ reason: "redistributed", serverRevision: 5, serverResponsibleAgentId: 99 });
  });

  it("permite reconciliação segura posterior via Reconciliar fila sem perder dados nem reenviar automaticamente", async () => {
    const send = vi.fn(async () => ({ ...readyServer, status: "pausada", statusRevision: 4 }));
    const reconcile = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([readyServer]);
    show(send, { incidents: [], onReconcile: reconcile });

    // Inicialmente indisponível: pendência preservada com conflito determinístico
    expect(loadPendingTransitions(window.sessionStorage, scope)[0]!.conflict?.reason).toBe("unavailable");
    expect((screen.getByRole("button", { name: "Enviar pendência" }) as HTMLButtonElement).disabled).toBe(true);

    // Primeira reconciliação mantém indisponível
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reconciliar fila" })));
    expect(send).not.toHaveBeenCalled();
    expect(loadPendingTransitions(window.sessionStorage, scope)[0]!.conflict?.reason).toBe("unavailable");

    // Segunda reconciliação recupera exatamente a revisão esperada: limpa conflito e libera envio manual
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reconciliar fila" })));
    expect(send).not.toHaveBeenCalled();
    expect(loadPendingTransitions(window.sessionStorage, scope)[0]!.conflict).toBeUndefined();
    expect((screen.getByRole("button", { name: "Enviar pendência" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
