import { describe, expect, it } from "vitest";
import {
  DURABLE_EPOCH_KEY, DURABLE_QUEUE_KEY, DURABLE_QUEUE_POLICY, DurableQueueError, DurableTransitionQueue,
} from "./durableTransitionQueue";

const SCOPE = { actorUserId: 9, organizationId: 5, teamId: 7 };
const CMD = "3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b";
const CMD2 = "6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

/** Server double honoring global UNIQUE(command_id) and CAS on statusRevision. */
function fakeServer(initial = { status: "aceita" as string, statusRevision: 3, teamId: 7 }) {
  const receipts = new Map<string, { hash: string; ack: Record<string, unknown> }>();
  const state = { ...initial };
  const calls: string[] = [];
  return {
    state, receipts, calls,
    send(item: ReturnType<DurableTransitionQueue["confirmSend"]>, opts: { loseResponse?: boolean } = {}) {
      calls.push(item.commandId);
      const hash = JSON.stringify(item);
      const existing = receipts.get(item.commandId);
      if (existing) {
        if (existing.hash !== hash) throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
        return existing.ack;
      }
      if (state.statusRevision !== item.expectedStatusRevision) throw Object.assign(new Error("stale"), { code: "CONFLICT" });
      const ack = { id: item.incidentId, status: item.nextStatus, statusRevision: state.statusRevision + 1, assignedTeamId: state.teamId, replayed: false };
      state.status = item.nextStatus; state.statusRevision += 1;
      receipts.set(item.commandId, { hash, ack });
      if (opts.loseResponse) throw Object.assign(new Error("network"), { code: "NETWORK" });
      return ack;
    },
  };
}

const draft = (commandId = CMD, extra: Partial<Parameters<DurableTransitionQueue["enqueue"]>[0]> = {}) =>
  ({ commandId, incidentId: 42, nextStatus: "em_atendimento" as const, expectedStatus: "aceita" as const, expectedStatusRevision: 3, note: "Chegada ao local", ...extra });

describe("F284 fila offline durável protegida (cliente)", () => {
  it("persiste UUID antes do envio e sobrevive a encerramento/reinício (conectividade)", () => {
    const storage = memoryStorage();
    const now = () => 1_000_000;
    const first = DurableTransitionQueue.open(storage, SCOPE, { now });
    first.enqueue(draft());
    // Process killed here: nothing was sent. A fresh instance reopens it.
    const reopened = DurableTransitionQueue.open(storage, SCOPE, { now });
    expect(reopened.epochId).toBe(first.epochId);
    expect(reopened.items()).toEqual([expect.objectContaining({ commandId: CMD, attempt: "pending" })]);
    expect(reopened.revalidate({ ...SCOPE })).toBe(true);
  });

  it("exige confirmação manual antes de cada transmissão", () => {
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    queue.enqueue(draft());
    expect(() => queue.confirmSend(CMD, false)).toThrow(DurableQueueError);
    try { queue.confirmSend(CMD, false); } catch (e) { expect((e as DurableQueueError).code).toBe("confirmation_required"); }
    expect(queue.get(CMD)?.attempt).toBe("pending");
    expect(queue.confirmSend(CMD, true).commandId).toBe(CMD);
    expect(queue.get(CMD)?.attempt).toBe("sent-unknown");
  });

  it("perda de resposta mantém sent-unknown e o mesmo UUID após reconexão", () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    queue.enqueue(draft());
    expect(() => server.send(queue.confirmSend(CMD, true), { loseResponse: true })).toThrow();
    const reconnected = DurableTransitionQueue.open(storage, SCOPE);
    reconnected.revalidate({ ...SCOPE });
    expect(reconnected.get(CMD)).toMatchObject({ commandId: CMD, attempt: "sent-unknown" });
    const ack = server.send(reconnected.confirmSend(CMD, true));
    expect(ack).toMatchObject({ replayed: false });
    expect(reconnected.acknowledge(CMD, ack as never)).toBe(true);
    expect(reconnected.items()).toHaveLength(0);
    expect(server.calls).toEqual([CMD, CMD]);
    expect(server.state.statusRevision).toBe(4); // applied exactly once
  });

  it("recupera ACK de replay após perda de resposta sem nova mutação", () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    queue.enqueue(draft());
    expect(() => server.send(queue.confirmSend(CMD, true), { loseResponse: true })).toThrow();
    const again = DurableTransitionQueue.open(storage, SCOPE);
    const ack = server.send(again.confirmSend(CMD, true));
    expect(ack.replayed).toBe(false); // double caches the same ack; server receipt drives replay
    expect(again.acknowledge(CMD, { ...(ack as never), replayed: true })).toBe(true);
    expect(server.state.statusRevision).toBe(4);
  });

  it("reenvio concorrente entre duas instâncias usa um único commandId", () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const a = DurableTransitionQueue.open(storage, SCOPE);
    a.enqueue(draft());
    const b = DurableTransitionQueue.open(storage, SCOPE);
    const ackA = server.send(a.confirmSend(CMD, true));
    expect(() => b.enqueue(draft())).toThrow(expect.objectContaining({ code: "invalid" })); // same UUID still pending
    const ackB = server.send(b.confirmSend(CMD, true));
    expect(a.acknowledge(CMD, ackA as never)).toBe(true);
    expect(() => b.acknowledge(CMD, ackB as never)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(server.calls).toEqual([CMD, CMD]);
    expect(server.state.statusRevision).toBe(4);
    expect(() => b.confirmSend(CMD, true)).toThrow(); // already acknowledged: no blind resend
  });

  it("UUID divergente: ACK com conteúdo diferente nunca remove a entrada", () => {
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    queue.enqueue(draft());
    queue.confirmSend(CMD, true);
    const wrong = [
      { id: 43, status: "em_atendimento", statusRevision: 4 },
      { id: 42, status: "pausada", statusRevision: 4 },
      { id: 42, status: "em_atendimento", statusRevision: 5 },
      { id: 42, status: "em_atendimento", statusRevision: 3 },
    ];
    for (const ack of wrong) {
      expect(() => queue.acknowledge(CMD, { ...ack, assignedTeamId: 7 } as never)).toThrow(DurableQueueError);
    }
    expect(queue.get(CMD)?.attempt).toBe("sent-unknown");
  });

  it("colisão de UUID com hash divergente no servidor não gera confirmação falsa", () => {
    const server = fakeServer();
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    queue.enqueue(draft());
    server.send(queue.confirmSend(CMD, true));
    const other = DurableTransitionQueue.open(memoryStorage(), SCOPE, { newEpochId: () => CMD2 });
    other.enqueue(draft(CMD, { note: "Outro conteúdo divergente" }));
    expect(() => server.send(other.confirmSend(CMD, true))).toThrow();
    expect(other.get(CMD)?.attempt).toBe("sent-unknown");
  });

  it("revogação (logout) impede reenvio da fila anterior", () => {
    const storage = memoryStorage();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    queue.enqueue(draft());
    queue.confirmSend(CMD, true);
    DurableTransitionQueue.revoke(storage);
    expect(() => DurableTransitionQueue.open(storage, SCOPE)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    expect(storage.getItem(DURABLE_QUEUE_KEY)).toBeNull();
    expect(() => queue.enqueue(draft(CMD2))).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    expect(() => queue.revalidate(SCOPE)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    const fresh = DurableTransitionQueue.open(storage, SCOPE);
    fresh.enqueue(draft(CMD2));
    expect(() => queue.confirmSend(CMD2, true)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    expect(fresh.get(CMD2)?.attempt).toBe("pending");
  });

  it("revogação invalida marcador mesmo quando a exclusão falha", () => {
    const storage = memoryStorage();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    queue.enqueue(draft());
    DurableTransitionQueue.revoke({ ...storage, removeItem: () => { throw new Error("blocked"); } });
    expect(() => queue.confirmSend(CMD, true)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
  });

  it("descritor inclui a equipe exigida no endpoint e rejeita estados fora da política", () => {
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    expect(() => queue.enqueue(draft(CMD, { nextStatus: "cancelada" }))).toThrow(DurableQueueError);
    queue.enqueue(draft());
    expect(queue.confirmSend(CMD, true)).toEqual({
      commandId: CMD, incidentId: 42, expectedStatus: "aceita", nextStatus: "em_atendimento",
      expectedStatusRevision: 3, expectedAssignedTeamId: 7, note: "Chegada ao local",
    });
    const ack = { id: 42, status: "em_atendimento" as const, statusRevision: 4, assignedTeamId: 8 };
    expect(() => queue.acknowledge(CMD, ack)).toThrow(expect.objectContaining({ code: "ack_mismatch" }));
    expect(queue.acknowledge(CMD, { ...ack, assignedTeamId: 7 })).toBe(true);
  });

  it("rejeita entrada adulterada de outro escopo", () => {
    const storage = memoryStorage();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    queue.enqueue(draft());
    const parsed = JSON.parse(storage.getItem(DURABLE_QUEUE_KEY)!);
    parsed.items[0].teamId = 8;
    storage.setItem(DURABLE_QUEUE_KEY, JSON.stringify(parsed));
    expect(() => queue.confirmSend(CMD, true)).toThrow(expect.objectContaining({ code: "invalid" }));
  });

  it("troca de usuário, empresa ou equipe descarta a fila (isolamento)", () => {
    for (const changed of [{ ...SCOPE, actorUserId: 10 }, { ...SCOPE, organizationId: 6 }, { ...SCOPE, teamId: 8 }]) {
      const storage = memoryStorage();
      const queue = DurableTransitionQueue.open(storage, SCOPE);
      queue.enqueue(draft());
      queue.confirmSend(CMD, true);
      expect(() => DurableTransitionQueue.open(storage, changed)).toThrow(expect.objectContaining({ code: "scope_changed" }));
      expect(storage.getItem(DURABLE_QUEUE_KEY)).toBeNull();
      // Reconnect inside a live instance also discards.
      const storage2 = memoryStorage();
      const live = DurableTransitionQueue.open(storage2, SCOPE);
      live.enqueue(draft());
      expect(() => live.revalidate(changed)).toThrow(expect.objectContaining({ code: "scope_changed" }));
      expect(() => live.items()).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    }
  });

  it("respeita TTL de 15 minutos sem reenviar trabalho expirado", () => {
    let clock = 1_000_000;
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE, { now: () => clock });
    queue.enqueue(draft());
    clock += DURABLE_QUEUE_POLICY.ttlMs - 1;
    expect(queue.items()).toHaveLength(1);
    clock += 1;
    expect(queue.items()).toHaveLength(0);
    expect(() => queue.confirmSend(CMD, true)).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  it("não aceita ACK antes de confirmação nem retém item após retrocesso do relógio", () => {
    let clock = 1_000_000;
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE, { now: () => clock });
    queue.enqueue(draft());
    expect(() => queue.acknowledge(CMD, {
      id: 42, status: "em_atendimento", statusRevision: 4, assignedTeamId: 7,
    })).toThrow(expect.objectContaining({ code: "ack_mismatch" }));
    clock--;
    expect(queue.items()).toHaveLength(0);
  });

  it("limita a 10 operações pendentes", () => {
    const queue = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    for (let i = 0; i < 10; i++) queue.enqueue(draft(CMD.replace(/^./, String(i))));
    expect(() => queue.enqueue(draft())).toThrow(expect.objectContaining({ code: "full" }));
  });

  it("nunca persiste tokens, credenciais ou coordenadas; falha fechado com storage adulterado", () => {
    const storage = memoryStorage();
    const queue = DurableTransitionQueue.open(storage, SCOPE);
    // Only the allowlisted descriptor is persisted; extra fields are dropped.
    queue.enqueue({ ...draft(), token: "jwt", latitude: -23.5, longitude: -46.6 } as never);
    const raw = storage.getItem(DURABLE_QUEUE_KEY)!;
    expect(raw).not.toMatch(/token|password|latitude|longitude/i);
    const parsed = JSON.parse(raw);
    parsed.items[0].latitude = -23.5;
    storage.setItem(DURABLE_QUEUE_KEY, JSON.stringify(parsed));
    expect(() => DurableTransitionQueue.open(storage, SCOPE)).toThrow(expect.objectContaining({ code: "invalid" }));
    const broken = { getItem: () => { throw new Error("quota"); }, setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
    expect(() => DurableTransitionQueue.open(broken, SCOPE)).toThrow(DurableQueueError);
  });

  it("epoch é não credencial e não é reaproveitado entre sessões novas", () => {
    const a = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    const b = DurableTransitionQueue.open(memoryStorage(), SCOPE);
    expect(a.epochId).not.toBe(b.epochId);
    expect(a.epochId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.epochId).not.toContain("jwt");
  });

  it("mantém o marcador de epoch e a chave estável do contrato", () => {
    expect(DURABLE_QUEUE_KEY).toBe("dispatch.durable-transition-queue.v1");
    expect(DURABLE_EPOCH_KEY).toBe("dispatch.durable-transition-epoch.v1");
    expect(DURABLE_QUEUE_POLICY).toMatchObject({ ttlMs: 900_000, maxPending: 10, manualConfirmation: true, operation: "incidents.transition" });
  });
});
