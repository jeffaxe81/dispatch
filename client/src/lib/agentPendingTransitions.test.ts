import { describe, expect, it } from "vitest";
import { AGENT_OFFLINE_TTL_MS, agentOfflineKey } from "./agentOffline";
import { clearSensitiveDispatchStorage } from "./dispatchSensitiveStorage";
import {
  evaluatePendingTransition,
  isCurrentPendingTransition,
  isValidPendingTransitionConfirmation,
  loadPendingTransitions,
  markPendingTransitionConflict,
  queuePendingTransition,
  reconcilePendingQueue,
  reconcilePendingTransition,
  removePendingTransition,
} from "./agentPendingTransitions";

function memory() {
  const map = new Map<string, string>();
  return {
    map,
    get length() { return map.size; },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
const scope = { userId: 8, organizationId: 2, teamId: 4 };
const item = {
  incidentId: 12,
  code: "OCO-12",
  expectedStatus: "em_atendimento" as const,
  expectedStatusRevision: 3,
  expectedResponsibleAgentId: 8,
  nextStatus: "pausada" as const,
  note: "Aguardando apoio",
};

describe("fila offline de situação (#320)", () => {
  it("isola por usuário, empresa e equipe e expira em 15 minutos", () => {
    const storage = memory();
    queuePendingTransition(storage, scope, item, 1000);
    expect(loadPendingTransitions(storage, scope, 1001)).toHaveLength(1);
    expect(loadPendingTransitions(storage, { ...scope, userId: 9 }, 1001)).toEqual([]);
    expect(loadPendingTransitions(storage, { ...scope, organizationId: 3 }, 1001)).toEqual([]);
    expect(loadPendingTransitions(storage, scope, 1000 + AGENT_OFFLINE_TTL_MS)).toEqual([]);
  });

  it("aceita só uma pendência por ocorrência e recusa transição ou nota inválida", () => {
    const storage = memory();
    queuePendingTransition(storage, scope, item);
    expect(() => queuePendingTransition(storage, scope, item)).toThrow(/Já existe/);
    expect(() => queuePendingTransition(memory(), scope, { ...item, note: "  " })).toThrow();
    expect(() => queuePendingTransition(memory(), scope, { ...item, expectedStatus: "aceita", nextStatus: "concluida" })).toThrow();
  });

  it("remove por descarte e no logout", () => {
    const storage = memory();
    queuePendingTransition(storage, scope, item);
    expect(removePendingTransition(storage, scope, loadPendingTransitions(storage, scope)[0]!)).toBe(true);
    expect(storage.map.size).toBe(0);
    queuePendingTransition(storage, scope, item);
    clearSensitiveDispatchStorage(storage);
    expect(storage.map.size).toBe(0);
  });

  it("só libera o envio quando situação e revisão não mudaram", () => {
    const pending = { ...item, id: "pt-12-3-1-1", createdAt: 1 };
    expect(reconcilePendingTransition(pending, { status: "em_atendimento", statusRevision: 3 })).toBe("ready");
    expect(reconcilePendingTransition(pending, { status: "pausada", statusRevision: 4 })).toBe("applied");
    expect(reconcilePendingTransition(pending, { status: "em_atendimento", statusRevision: 5 })).toBe("conflict");
    expect(reconcilePendingTransition(pending)).toBe("unavailable");
  });
});

describe("reconciliação offline de revisões e redistribuição ABA (#326)", () => {
  it("detecta pendência local com revisão antiga, regressão, ABA com mesmo status ou mesmo nextStatus e revisão inválida", () => {
    const pending = { ...item, id: "pt-12-3-1000-1", createdAt: 1000 };
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 5, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "aba_revision_mismatch" });
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 6, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "aba_revision_mismatch" });
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 2, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "revision_mismatch" });
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
      expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: invalid, responsibleAgentId: 8 }, scope))
        .toEqual({ state: "conflict", reason: "invalid_server_revision" });
    }
  });

  it("detecta ocorrência redistribuída para outro agente, equipe ou devolvida antes do envio", () => {
    const pending = { ...item, id: "pt-12-3-1000-2", createdAt: 1000 };
    // Outro agente assumiu mesmo na mesma revisão ou na revisão seguinte com nextStatus
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: 99 }, scope))
      .toEqual({ state: "conflict", reason: "redistributed" });
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 4, responsibleAgentId: 99 }, scope))
      .toEqual({ state: "conflict", reason: "redistributed" });
    // Atendimento devolvido exigindo nova posse
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: null, ownershipClaimRequired: true }, scope))
      .toEqual({ state: "conflict", reason: "ownership_claim_required" });
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: null }, scope))
      .toEqual({ state: "conflict", reason: "ownership_claim_required" });
    // Reatribuída a outra equipe
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: 8, assignedTeamId: 77 }, scope))
      .toEqual({ state: "conflict", reason: "redistributed" });
  });

  it("detecta alteração de status ou divergência de ocorrência/código no servidor", () => {
    const pending = { ...item, id: "pt-12-3-1000-3", createdAt: 1000 };
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-12", status: "concluida", statusRevision: 4, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "status_changed" });
    expect(evaluatePendingTransition(pending, { id: 99, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "incident_mismatch" });
    expect(evaluatePendingTransition(pending, { id: 12, code: "OCO-99", status: "em_atendimento", statusRevision: 3, responsibleAgentId: 8 }, scope))
      .toEqual({ state: "conflict", reason: "incident_mismatch" });
  });

  it("impede exclusão de pendência diferente mesmo no mesmo milissegundo e preserva dados locais", () => {
    const storage = memory();
    const first = queuePendingTransition(storage, scope, item, 5_000);
    expect(removePendingTransition(storage, scope, first, 5_000)).toBe(true);
    const second = queuePendingTransition(storage, scope, item, 5_000);
    expect(second.id).not.toBe(first.id);
    expect(isCurrentPendingTransition(storage, scope, first, 5_000)).toBe(false);
    expect(removePendingTransition(storage, scope, first, 5_000)).toBe(false);
    expect(loadPendingTransitions(storage, scope, 5_000)).toEqual([second]);
  });

  it("marca conflito de forma determinística sem perda de dados e permite reconciliação idempotente posterior", () => {
    const storage = memory();
    const queued = queuePendingTransition(storage, scope, item, 1_000);

    const firstPass = reconcilePendingQueue(
      storage,
      scope,
      [{ id: 12, code: "OCO-12", status: "pausada", statusRevision: 6, responsibleAgentId: 99, assignedTeamId: 4 }],
      1_500,
    );
    expect(firstPass).toHaveLength(1);
    expect(firstPass[0]).toMatchObject({ state: "conflict", reason: "redistributed" });
    expect(firstPass[0]!.item).toMatchObject({
      id: queued.id,
      incidentId: 12,
      code: "OCO-12",
      expectedStatusRevision: 3,
      note: "Aguardando apoio",
      conflict: {
        reason: "redistributed",
        detectedAt: 1_500,
        serverStatus: "pausada",
        serverRevision: 6,
        serverResponsibleAgentId: 99,
      },
    });

    // Reprocessamento idempotente mantém exatamente o mesmo conflito e o mesmo timestamp original
    const secondPass = reconcilePendingQueue(
      storage,
      scope,
      [{ id: 12, code: "OCO-12", status: "pausada", statusRevision: 6, responsibleAgentId: 99, assignedTeamId: 4 }],
      1_600,
    );
    expect(secondPass[0]!.item.conflict?.detectedAt).toBe(1_500);

    // Mesmo com conflito marcado, identidade permanece íntegra para conferência/descarte explícito
    expect(isCurrentPendingTransition(storage, scope, queued, 1_650)).toBe(true);

    // Marcação direta também é idempotente e preserva todos os campos
    const marked = markPendingTransitionConflict(storage, scope, queued, { reason: "aba_revision_mismatch", serverStatus: "em_atendimento", serverRevision: 7 }, 1_700);
    expect(marked?.note).toBe("Aguardando apoio");
    expect(marked?.conflict?.reason).toBe("aba_revision_mismatch");

    // Reconciliação segura posterior limpa conflito transitório quando o servidor confirma exatamente a baseline esperada
    const recovered = reconcilePendingQueue(
      storage,
      scope,
      [{ id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 3, responsibleAgentId: 8, assignedTeamId: 4 }],
      1_800,
    );
    expect(recovered[0]).toMatchObject({ state: "ready" });
    expect(recovered[0]!.item.conflict).toBeUndefined();
  });

  it("valida estritamente a resposta de confirmação do servidor antes de concluir uma pendência", () => {
    const pending = { ...item, id: "pt-12-3-1000-4", createdAt: 1000 };
    expect(isValidPendingTransitionConfirmation(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 4, responsibleAgentId: 8, assignedTeamId: 4 }, scope)).toBe(true);
    expect(isValidPendingTransitionConfirmation(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 5, responsibleAgentId: 8, assignedTeamId: 4 }, scope)).toBe(false);
    expect(isValidPendingTransitionConfirmation(pending, { id: 12, code: "OCO-12", status: "em_atendimento", statusRevision: 4, responsibleAgentId: 8, assignedTeamId: 4 }, scope)).toBe(false);
    expect(isValidPendingTransitionConfirmation(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 4, responsibleAgentId: 9, assignedTeamId: 4 }, scope)).toBe(false);
    expect(isValidPendingTransitionConfirmation(pending, { id: 99, code: "OCO-12", status: "pausada", statusRevision: 4, responsibleAgentId: 8, assignedTeamId: 4 }, scope)).toBe(false);
    expect(isValidPendingTransitionConfirmation(pending, { id: 12, code: "OCO-12", status: "pausada", statusRevision: 4, responsibleAgentId: null }, scope)).toBe(false);
  });

  it("normaliza entrada legada sem id sem aceitar id adulterado", () => {
    const storage = memory();
    const key = agentOfflineKey(scope, "list").replace(/list$/, "queue");
    storage.setItem(key, JSON.stringify([
      { incidentId: 12, code: "OCO-12", expectedStatus: "em_atendimento", expectedStatusRevision: 3, nextStatus: "pausada", note: "Legado", createdAt: 1000 },
      { id: "id invalido!", incidentId: 13, code: "OCO-13", expectedStatus: "em_atendimento", expectedStatusRevision: 2, nextStatus: "pausada", note: "Adulterado", createdAt: 1000 },
    ]));
    const loaded = loadPendingTransitions(storage, scope, 1100);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.id).toBe("legacy-12-3-1000");
  });
});
