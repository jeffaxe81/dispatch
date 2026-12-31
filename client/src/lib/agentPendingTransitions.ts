/** Fila offline de mudanças de situação do agente (#320 / #326).
 * Nada é enviado automaticamente: o agente confirma cada envio após a revalidação.
 * A reconciliação compara ocorrência, identificador da pendência, revisão monotônica,
 * agente responsável e estado autoritativo no servidor antes de liberar envio ou exclusão.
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
const CONFLICT_REASONS = new Set([
  "invalid_server_revision",
  "incident_mismatch",
  "redistributed",
  "ownership_claim_required",
  "revision_mismatch",
  "status_changed",
  "aba_revision_mismatch",
  "unavailable",
]);

export type PendingTransitionConflictReason =
  | "invalid_server_revision"
  | "incident_mismatch"
  | "redistributed"
  | "ownership_claim_required"
  | "revision_mismatch"
  | "status_changed"
  | "aba_revision_mismatch"
  | "unavailable";

export type PendingTransitionConflict = {
  reason: PendingTransitionConflictReason;
  detectedAt: number;
  serverStatus?: string;
  serverRevision?: number;
  serverResponsibleAgentId?: number | null;
};

export type PendingTransition = {
  id: string;
  incidentId: number;
  code: string;
  expectedStatus: Exclude<Status, "concluida">;
  expectedStatusRevision: number;
  expectedResponsibleAgentId?: number | null;
  nextStatus: Exclude<Status, "aceita">;
  note: string;
  createdAt: number;
  conflict?: PendingTransitionConflict;
};

export type QueuePendingTransitionInput = Omit<PendingTransition, "id" | "createdAt" | "conflict"> & {
  id?: string;
};

export type PendingTransitionState = "ready" | "applied" | "conflict" | "unavailable";

export type ServerIncidentSnapshot = {
  id?: number;
  code?: string;
  status: string;
  statusRevision: number;
  responsibleAgentId?: number | null;
  ownershipClaimRequired?: boolean;
  assignedTeamId?: number | null;
};

export type PendingTransitionReconciliation = {
  state: PendingTransitionState;
  reason?: PendingTransitionConflictReason;
};

export type ReconciledPendingTransition = PendingTransitionReconciliation & {
  item: PendingTransition;
};

let pendingSequence = 0;

const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const validPendingId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9._:-]{1,120}$/.test(value);
const keyFor = (scope: AgentOfflineScope) => agentOfflineKey(scope, "list").replace(/list$/, "queue");

function createPendingTransitionId(incidentId: number, expectedStatusRevision: number, createdAt: number) {
  pendingSequence += 1;
  return `pt-${incidentId}-${expectedStatusRevision}-${createdAt}-${pendingSequence}`;
}

function validConflict(value: unknown, now: number): value is PendingTransitionConflict {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const conflict = value as Record<string, unknown>;
  return typeof conflict.reason === "string" && CONFLICT_REASONS.has(conflict.reason) &&
    Number.isSafeInteger(conflict.detectedAt) && (conflict.detectedAt as number) >= 0 && (conflict.detectedAt as number) <= now &&
    (conflict.serverStatus === undefined || (typeof conflict.serverStatus === "string" && conflict.serverStatus.length > 0 && conflict.serverStatus.length <= 60)) &&
    (conflict.serverRevision === undefined || positive(conflict.serverRevision)) &&
    (conflict.serverResponsibleAgentId === undefined || conflict.serverResponsibleAgentId === null || positive(conflict.serverResponsibleAgentId));
}

function valid(value: unknown, now: number): value is PendingTransition {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return validPendingId(item.id) &&
    positive(item.incidentId) && positive(item.expectedStatusRevision) &&
    (item.expectedResponsibleAgentId === undefined || item.expectedResponsibleAgentId === null || positive(item.expectedResponsibleAgentId)) &&
    typeof item.code === "string" && /^[a-zA-Z0-9_-]{1,60}$/.test(item.code) &&
    typeof item.expectedStatus === "string" && typeof item.nextStatus === "string" &&
    Boolean(ALLOWED[item.expectedStatus]?.includes(item.nextStatus)) &&
    typeof item.note === "string" && item.note.trim().length >= 3 && item.note.length <= 1000 &&
    Number.isSafeInteger(item.createdAt) && (item.createdAt as number) >= 0 && (item.createdAt as number) <= now &&
    now < (item.createdAt as number) + AGENT_OFFLINE_TTL_MS &&
    (item.conflict === undefined || validConflict(item.conflict, now));
}

function normalizeStoredItem(value: unknown, now: number): PendingTransition | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const candidate = raw.id === undefined && positive(raw.incidentId) && positive(raw.expectedStatusRevision) && Number.isSafeInteger(raw.createdAt)
    ? { ...raw, id: `legacy-${raw.incidentId}-${raw.expectedStatusRevision}-${raw.createdAt}` }
    : raw;
  return valid(candidate, now) ? candidate : null;
}

export function loadPendingTransitions(storage: StoragePort, scope: AgentOfflineScope, now = Date.now()): PendingTransition[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(keyFor(scope)) ?? "[]");
    if (!Array.isArray(value)) return [];
    const seenIds = new Set<string>();
    const seenIncidents = new Set<number>();
    const result: PendingTransition[] = [];
    for (const raw of value) {
      const normalized = normalizeStoredItem(raw, now);
      if (!normalized || seenIds.has(normalized.id) || seenIncidents.has(normalized.incidentId)) continue;
      seenIds.add(normalized.id);
      seenIncidents.add(normalized.incidentId);
      result.push(normalized);
      if (result.length >= MAX_PENDING) break;
    }
    return result;
  } catch {
    return [];
  }
}

function persist(storage: StoragePort, scope: AgentOfflineScope, items: PendingTransition[]) {
  if (items.length) storage.setItem(keyFor(scope), JSON.stringify(items));
  else storage.removeItem(keyFor(scope));
}

/** Uma pendência por ocorrência: a segunda é recusada para não encadear revisões presumidas. */
export function queuePendingTransition(
  storage: StoragePort,
  scope: AgentOfflineScope,
  item: QueuePendingTransitionInput,
  now = Date.now(),
): PendingTransition {
  const id = item.id ?? createPendingTransitionId(item.incidentId, item.expectedStatusRevision, now);
  const next: PendingTransition = {
    ...item,
    id,
    note: item.note.trim(),
    createdAt: now,
  };
  if (!valid(next, now)) throw new Error("Informe uma atualização de 3 a 1000 caracteres.");
  const items = loadPendingTransitions(storage, scope, now);
  if (items.some(current => current.incidentId === next.incidentId || current.id === next.id))
    throw new Error("Já existe uma pendência para esta ocorrência. Envie ou descarte antes.");
  if (items.length >= MAX_PENDING) throw new Error("Limite de pendências atingido.");
  persist(storage, scope, [...items, next]);
  return next;
}

export function samePendingTransition(left: PendingTransition, right: PendingTransition) {
  return left.id === right.id &&
    left.incidentId === right.incidentId &&
    left.createdAt === right.createdAt &&
    left.code === right.code &&
    left.expectedStatus === right.expectedStatus &&
    left.expectedStatusRevision === right.expectedStatusRevision &&
    (left.expectedResponsibleAgentId ?? undefined) === (right.expectedResponsibleAgentId ?? undefined) &&
    left.nextStatus === right.nextStatus &&
    left.note === right.note;
}

function sameConflict(left?: PendingTransitionConflict, right?: PendingTransitionConflict) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.reason === right.reason &&
    left.serverStatus === right.serverStatus &&
    left.serverRevision === right.serverRevision &&
    left.serverResponsibleAgentId === right.serverResponsibleAgentId;
}

/** An older rendered entry must not send or delete its replacement. */
export function isCurrentPendingTransition(storage: StoragePort, scope: AgentOfflineScope, expected: PendingTransition, now = Date.now()) {
  if (!validPendingId(expected.id) || !positive(expected.incidentId)) return false;
  return loadPendingTransitions(storage, scope, now).some(current => samePendingTransition(current, expected));
}

export function removePendingTransition(storage: StoragePort, scope: AgentOfflineScope, expected: PendingTransition, now = Date.now()): boolean {
  if (!validPendingId(expected.id) || !positive(expected.incidentId)) return false;
  const items = loadPendingTransitions(storage, scope, now);
  const remaining = items.filter(item => !samePendingTransition(item, expected));
  if (remaining.length !== items.length) {
    persist(storage, scope, remaining);
    return true;
  }
  return false;
}

export function markPendingTransitionConflict(
  storage: StoragePort,
  scope: AgentOfflineScope,
  expected: PendingTransition,
  conflict: Omit<PendingTransitionConflict, "detectedAt"> & { detectedAt?: number },
  now = Date.now(),
): PendingTransition | null {
  const nextConflict: PendingTransitionConflict = {
    reason: conflict.reason,
    detectedAt: conflict.detectedAt ?? now,
    ...(conflict.serverStatus !== undefined ? { serverStatus: conflict.serverStatus } : {}),
    ...(conflict.serverRevision !== undefined && positive(conflict.serverRevision) ? { serverRevision: conflict.serverRevision } : {}),
    ...(conflict.serverResponsibleAgentId !== undefined ? { serverResponsibleAgentId: conflict.serverResponsibleAgentId } : {}),
  };
  if (!validConflict(nextConflict, now)) return null;
  const items = loadPendingTransitions(storage, scope, now);
  let updated: PendingTransition | null = null;
  let changed = false;
  const nextItems = items.map(item => {
    if (!samePendingTransition(item, expected)) return item;
    if (sameConflict(item.conflict, nextConflict)) {
      updated = item;
      return item;
    }
    changed = true;
    updated = { ...item, conflict: nextConflict };
    return updated;
  });
  if (changed) persist(storage, scope, nextItems);
  return updated;
}

export function evaluatePendingTransition(
  item: Pick<PendingTransition, "incidentId" | "code" | "expectedStatus" | "expectedStatusRevision" | "expectedResponsibleAgentId" | "nextStatus"> & { id?: string },
  server?: ServerIncidentSnapshot | null,
  scope?: Pick<AgentOfflineScope, "userId" | "teamId">,
): PendingTransitionReconciliation {
  if (!server) return { state: "unavailable", reason: "unavailable" };
  if (server.id !== undefined && server.id !== item.incidentId) {
    return { state: "conflict", reason: "incident_mismatch" };
  }
  if (server.code !== undefined && server.code !== item.code) {
    return { state: "conflict", reason: "incident_mismatch" };
  }
  if (scope && server.assignedTeamId !== undefined && server.assignedTeamId !== scope.teamId) {
    return { state: "conflict", reason: "redistributed" };
  }
  if (!positive(server.statusRevision)) {
    return { state: "conflict", reason: "invalid_server_revision" };
  }
  if (server.ownershipClaimRequired === true) {
    return { state: "conflict", reason: "ownership_claim_required" };
  }
  if (server.responsibleAgentId !== undefined) {
    if (server.responsibleAgentId !== null) {
      if (scope && server.responsibleAgentId !== scope.userId) {
        return { state: "conflict", reason: "redistributed" };
      }
      if (item.expectedResponsibleAgentId != null && server.responsibleAgentId !== item.expectedResponsibleAgentId) {
        return { state: "conflict", reason: "redistributed" };
      }
      if (item.expectedResponsibleAgentId === null && server.statusRevision === item.expectedStatusRevision) {
        return { state: "conflict", reason: "redistributed" };
      }
    } else if (item.expectedResponsibleAgentId != null) {
      return { state: "conflict", reason: "ownership_claim_required" };
    }
  }
  if (server.statusRevision === item.expectedStatusRevision) {
    if (server.status === item.expectedStatus) return { state: "ready" };
    return { state: "conflict", reason: "status_changed" };
  }
  if (server.statusRevision < item.expectedStatusRevision) {
    return { state: "conflict", reason: "revision_mismatch" };
  }
  if (server.statusRevision === item.expectedStatusRevision + 1 && server.status === item.nextStatus) {
    return { state: "applied" };
  }
  if (server.status === item.expectedStatus || server.status === item.nextStatus) {
    return { state: "conflict", reason: "aba_revision_mismatch" };
  }
  return { state: "conflict", reason: "status_changed" };
}

export function reconcilePendingTransition(
  item: Pick<PendingTransition, "incidentId" | "code" | "expectedStatus" | "expectedStatusRevision" | "expectedResponsibleAgentId" | "nextStatus"> & { id?: string },
  server?: ServerIncidentSnapshot | null,
  scope?: Pick<AgentOfflineScope, "userId" | "teamId">,
): PendingTransitionState {
  return evaluatePendingTransition(item, server, scope).state;
}

/**
 * Reconcilia todas as pendências contra o retrato autoritativo do servidor.
 * Preserva integralmente os dados locais, marca conflitos de forma determinística
 * e nunca exclui ou envia pendências automaticamente.
 */
export function reconcilePendingQueue(
  storage: StoragePort,
  scope: AgentOfflineScope,
  incidents: readonly ServerIncidentSnapshot[],
  now = Date.now(),
): ReconciledPendingTransition[] {
  const items = loadPendingTransitions(storage, scope, now);
  if (!items.length) return [];
  const byId = new Map<number, ServerIncidentSnapshot>();
  for (const incident of incidents) {
    if (positive(incident.id)) byId.set(incident.id, incident);
  }
  let changed = false;
  const nextItems: PendingTransition[] = [];
  const reconciled: ReconciledPendingTransition[] = [];
  for (const item of items) {
    const server = byId.get(item.incidentId);
    const evaluation = evaluatePendingTransition(item, server, scope);
    let current = item;
    if (evaluation.state === "conflict" || evaluation.state === "unavailable") {
      const nextConflict: PendingTransitionConflict = {
        reason: evaluation.reason ?? "unavailable",
        detectedAt: now,
        ...(server?.status !== undefined ? { serverStatus: server.status } : {}),
        ...(server && positive(server.statusRevision) ? { serverRevision: server.statusRevision } : {}),
        ...(server?.responsibleAgentId !== undefined ? { serverResponsibleAgentId: server.responsibleAgentId } : {}),
      };
      if (!sameConflict(item.conflict, nextConflict)) {
        current = { ...item, conflict: nextConflict };
        changed = true;
      }
    } else if (item.conflict !== undefined) {
      const { conflict: _cleared, ...rest } = item;
      current = rest;
      changed = true;
    }
    nextItems.push(current);
    reconciled.push({ item: current, ...evaluation });
  }
  if (changed) persist(storage, scope, nextItems);
  return reconciled;
}

/** Valida a resposta autoritativa do servidor antes de confirmar e remover uma pendência. */
export function isValidPendingTransitionConfirmation(
  item: PendingTransition,
  confirmed: ServerIncidentSnapshot | null | undefined,
  scope?: Pick<AgentOfflineScope, "userId" | "teamId">,
): boolean {
  if (confirmed == null) return true;
  if (typeof confirmed !== "object" || Array.isArray(confirmed)) return false;
  if (Object.keys(confirmed).length === 0) return true;
  if (confirmed.id !== undefined && confirmed.id !== item.incidentId) return false;
  if (confirmed.code !== undefined && confirmed.code !== item.code) return false;
  if (!positive(confirmed.statusRevision) || confirmed.statusRevision !== item.expectedStatusRevision + 1) return false;
  if (confirmed.status !== item.nextStatus) return false;
  if (confirmed.ownershipClaimRequired === true) return false;
  if (scope && confirmed.assignedTeamId !== undefined && confirmed.assignedTeamId !== scope.teamId) return false;
  if (confirmed.responsibleAgentId !== undefined) {
    if (confirmed.responsibleAgentId === null) return false;
    if (scope && confirmed.responsibleAgentId !== scope.userId) return false;
    if (item.expectedResponsibleAgentId != null && confirmed.responsibleAgentId !== item.expectedResponsibleAgentId) return false;
  }
  return true;
}
