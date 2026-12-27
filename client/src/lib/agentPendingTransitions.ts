/** Fila offline de mudanças de situação do agente (#320).
 * Nada é enviado automaticamente: o agente confirma cada envio após a revalidação.
 * A idempotência vem de expectedStatusRevision, conferida pelo servidor sob lock.
 */
import { AGENT_OFFLINE_TTL_MS, agentOfflineKey, type AgentOfflineScope } from "./agentOffline";

type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Status = "aceita" | "em_atendimento" | "pausada" | "concluida";
const ALLOWED: Record<string, readonly string[]> = {
  aceita: ["em_atendimento"],
  em_atendimento: ["pausada", "concluida"],
  pausada: ["em_atendimento"],
};
const MAX_PENDING = 10;

export type PendingTransition = {
  incidentId: number;
  code: string;
  expectedStatus: Exclude<Status, "concluida">;
  expectedStatusRevision: number;
  nextStatus: Exclude<Status, "aceita">;
  note: string;
  createdAt: number;
};
export type PendingTransitionState = "ready" | "applied" | "conflict" | "unavailable";

const positive = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const keyFor = (scope: AgentOfflineScope) => agentOfflineKey(scope, "list").replace(/list$/, "queue");

function valid(value: unknown, now: number): value is PendingTransition {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return positive(item.incidentId) && positive(item.expectedStatusRevision) &&
    typeof item.code === "string" && /^[a-zA-Z0-9_-]{1,60}$/.test(item.code) &&
    typeof item.expectedStatus === "string" && typeof item.nextStatus === "string" &&
    Boolean(ALLOWED[item.expectedStatus]?.includes(item.nextStatus)) &&
    typeof item.note === "string" && item.note.trim().length >= 3 && item.note.length <= 1000 &&
    Number.isSafeInteger(item.createdAt) && (item.createdAt as number) <= now &&
    now < (item.createdAt as number) + AGENT_OFFLINE_TTL_MS;
}

export function loadPendingTransitions(storage: StoragePort, scope: AgentOfflineScope, now = Date.now()): PendingTransition[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(keyFor(scope)) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is PendingTransition => valid(item, now)).slice(0, MAX_PENDING) : [];
  } catch {
    return [];
  }
}

function persist(storage: StoragePort, scope: AgentOfflineScope, items: PendingTransition[]) {
  if (items.length) storage.setItem(keyFor(scope), JSON.stringify(items));
  else storage.removeItem(keyFor(scope));
}

/** Uma pendência por ocorrência: a segunda é recusada para não encadear revisões presumidas. */
export function queuePendingTransition(storage: StoragePort, scope: AgentOfflineScope, item: Omit<PendingTransition, "createdAt">, now = Date.now()) {
  const next = { ...item, note: item.note.trim(), createdAt: now };
  if (!valid(next, now)) throw new Error("Informe uma atualização de 3 a 1000 caracteres.");
  const items = loadPendingTransitions(storage, scope, now);
  if (items.some(current => current.incidentId === next.incidentId))
    throw new Error("Já existe uma pendência para esta ocorrência. Envie ou descarte antes.");
  if (items.length >= MAX_PENDING) throw new Error("Limite de pendências atingido.");
  persist(storage, scope, [...items, next]);
}

function samePendingTransition(left: PendingTransition, right: PendingTransition) {
  return left.incidentId === right.incidentId && left.createdAt === right.createdAt &&
    left.code === right.code && left.expectedStatus === right.expectedStatus &&
    left.expectedStatusRevision === right.expectedStatusRevision &&
    left.nextStatus === right.nextStatus && left.note === right.note;
}

/** An older rendered entry must not send or delete its replacement. */
export function isCurrentPendingTransition(storage: StoragePort, scope: AgentOfflineScope, expected: PendingTransition, now = Date.now()) {
  return loadPendingTransitions(storage, scope, now).some(current => samePendingTransition(current, expected));
}

export function removePendingTransition(storage: StoragePort, scope: AgentOfflineScope, expected: PendingTransition, now = Date.now()) {
  const items = loadPendingTransitions(storage, scope, now);
  const remaining = items.filter(item => !samePendingTransition(item, expected));
  if (remaining.length !== items.length) persist(storage, scope, remaining);
}

export function reconcilePendingTransition(item: PendingTransition, server?: { status: string; statusRevision: number }): PendingTransitionState {
  if (!server) return "unavailable";
  if (server.statusRevision === item.expectedStatusRevision && server.status === item.expectedStatus) return "ready";
  return server.status === item.nextStatus ? "applied" : "conflict";
}
