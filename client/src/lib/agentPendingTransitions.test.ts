import { describe, expect, it } from "vitest";
import { AGENT_OFFLINE_TTL_MS } from "./agentOffline";
import { clearSensitiveDispatchStorage } from "./dispatchSensitiveStorage";
import { loadPendingTransitions, queuePendingTransition, reconcilePendingTransition, removePendingTransition } from "./agentPendingTransitions";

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
const item = { incidentId: 12, code: "OCO-12", expectedStatus: "em_atendimento" as const, expectedStatusRevision: 3, nextStatus: "pausada" as const, note: "Aguardando apoio" };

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
    removePendingTransition(storage, scope, loadPendingTransitions(storage, scope)[0]!);
    expect(storage.map.size).toBe(0);
    queuePendingTransition(storage, scope, item);
    clearSensitiveDispatchStorage(storage);
    expect(storage.map.size).toBe(0);
  });
  it("só libera o envio quando situação e revisão não mudaram", () => {
    const pending = { ...item, createdAt: 1 };
    expect(reconcilePendingTransition(pending, { status: "em_atendimento", statusRevision: 3 })).toBe("ready");
    expect(reconcilePendingTransition(pending, { status: "pausada", statusRevision: 4 })).toBe("applied");
    expect(reconcilePendingTransition(pending, { status: "em_atendimento", statusRevision: 5 })).toBe("conflict");
    expect(reconcilePendingTransition(pending)).toBe("unavailable");
  });
});
