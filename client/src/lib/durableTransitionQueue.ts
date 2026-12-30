/**
 * F284 — protected durable queue for incident transitions (laboratory only).
 *
 * Policy D8–D11 (approved for lab): 15 min TTL, at most 10 pending operations,
 * only incidents.transition, persistent UUID v4 (lowercase) per command,
 * manual confirmation before every transmission, and revalidation of session
 * epoch plus organization/team/actor scope. Never stores tokens, credentials,
 * coordinates or free-form personal data: only the transition descriptor.
 *
 * The queue is a local reminder of an attempted command; it is never
 * authorization. The server re-authorizes every send under lock.
 */
export const DURABLE_QUEUE_POLICY = Object.freeze({
  ttlMs: 15 * 60 * 1000,
  maxPending: 10,
  operation: "incidents.transition",
  manualConfirmation: true,
});

export const DURABLE_QUEUE_KEY = "dispatch.durable-transition-queue.v1";
export const DURABLE_EPOCH_KEY = "dispatch.durable-transition-epoch.v1";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INCIDENT_STATUSES = ["triagem", "aguardando_despacho", "despachada", "aceita", "em_atendimento", "pausada", "concluida", "cancelada"] as const;
export type DurableNextStatus = (typeof INCIDENT_STATUSES)[number];
const NEXT_STATUSES: readonly DurableNextStatus[] = ["em_atendimento", "pausada", "concluida"];

export type DurableScope = { actorUserId: number; organizationId: number; teamId: number };

export type DurableQueueItem = DurableScope & {
  commandId: string;
  incidentId: number;
  nextStatus: DurableNextStatus;
  expectedStatus?: DurableNextStatus;
  expectedStatusRevision: number;
  note: string;
  enqueuedAtMs: number;
  attempt: "pending" | "sent-unknown";
  sentAtMs?: number;
};

export type DurableAck = {
  id: number;
  status: DurableNextStatus;
  statusRevision: number;
  responsibleAgentId?: number | null;
  assignedTeamId?: number;
  replayed?: boolean;
};

type StoredState = { epochId: string; scope: DurableScope; items: DurableQueueItem[] };

export type QueueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export class DurableQueueError extends Error {
  constructor(public readonly code:
    | "invalid" | "expired" | "full" | "not_found" | "scope_changed" | "epoch_revoked"
    | "confirmation_required" | "ack_mismatch" | "storage_unavailable") {
    super(code);
  }
}

export const createCommandId = (): string =>
  (globalThis.crypto as Crypto).randomUUID().toLowerCase();

export const isCommandId = (value: unknown): value is string => typeof value === "string" && UUID_V4.test(value);

const positiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 2147483647;
const sameScope = (a: DurableScope, b: DurableScope) =>
  a.actorUserId === b.actorUserId && a.organizationId === b.organizationId && a.teamId === b.teamId;

function validScope(scope: DurableScope | null | undefined): scope is DurableScope {
  return !!scope && positiveInt(scope.actorUserId) && positiveInt(scope.organizationId) && positiveInt(scope.teamId);
}

function validItems(items: unknown, scope: DurableScope): items is DurableQueueItem[] {
  return Array.isArray(items) && items.length <= DURABLE_QUEUE_POLICY.maxPending
    && items.every(item => validItem(item) && sameScope(item, scope))
    && new Set(items.map(item => item.commandId)).size === items.length;
}

function validItem(value: unknown): value is DurableQueueItem {
  if (!value || typeof value !== "object") return false;
  const item = value as DurableQueueItem;
  const allowedKeys = new Set(["actorUserId", "attempt", "commandId", "enqueuedAtMs", "expectedStatus",
    "expectedStatusRevision", "incidentId", "nextStatus", "note", "organizationId", "sentAtMs", "teamId"]);
  const keys = Object.keys(item);
  // Rejects any extra field, such as a token, password or coordinates.
  if (keys.some(key => !allowedKeys.has(key))) return false; // rejects extra fields such as tokens or coordinates
  return isCommandId(item.commandId) && positiveInt(item.incidentId) && positiveInt(item.expectedStatusRevision) && item.expectedStatusRevision < 2147483647
    && NEXT_STATUSES.includes(item.nextStatus)
    && (item.expectedStatus === undefined || INCIDENT_STATUSES.includes(item.expectedStatus))
    && typeof item.note === "string" && item.note.trim().length >= 3 && item.note.length <= 1000
    && Number.isSafeInteger(item.enqueuedAtMs) && item.enqueuedAtMs > 0
    && (item.attempt === "pending" || item.attempt === "sent-unknown")
    && (item.sentAtMs === undefined || (Number.isSafeInteger(item.sentAtMs) && item.sentAtMs > 0))
    && positiveInt(item.actorUserId) && positiveInt(item.organizationId) && positiveInt(item.teamId);
}

/**
 * One queue bound to one authenticated session epoch. A new epoch is created at
 * login; logout revokes it. Any actor/organization/team/epoch divergence discards
 * the queue instead of risking a replay under another identity.
 */
export class DurableTransitionQueue {
  private constructor(private readonly storage: QueueStorage, private state: StoredState, private readonly now: () => number) {}

  static open(storage: QueueStorage, scope: DurableScope, options: { now?: () => number; newEpochId?: () => string } = {}) {
    if (!validScope(scope)) throw new DurableQueueError("invalid");
    const now = options.now ?? (() => Date.now());
    let raw: string | null; let storedEpoch: string | null;
    try { raw = storage.getItem(DURABLE_QUEUE_KEY); storedEpoch = storage.getItem(DURABLE_EPOCH_KEY); }
    catch { throw new DurableQueueError("storage_unavailable"); }
    if (raw) {
      let parsed: StoredState | null = null;
      try { parsed = JSON.parse(raw) as StoredState; } catch { parsed = null; }
      const structurallyOk = parsed && typeof parsed.epochId === "string" && isCommandId(parsed.epochId)
        && validScope(parsed.scope) && sameScope(parsed.scope, scope) && storedEpoch === parsed.epochId
        && validItems(parsed.items, scope);
      if (!structurallyOk) {
        // Tampered, foreign or storage of another epoch: never reuse it.
        DurableTransitionQueue.clear(storage);
        const changed = Boolean(parsed?.scope) && !sameScope(parsed!.scope, scope);
        throw new DurableQueueError(changed ? "scope_changed" : "invalid");
      }
      return new DurableTransitionQueue(storage, parsed!, now);
    }
    if (storedEpoch) {
      // Leftover epoch marker without queue: previous epoch was revoked.
      DurableTransitionQueue.clear(storage);
      throw new DurableQueueError("epoch_revoked");
    }
    const epochId = (options.newEpochId ?? createCommandId)();
    if (!isCommandId(epochId)) throw new DurableQueueError("invalid");
    const state: StoredState = { epochId, scope: { ...scope }, items: [] };
    DurableTransitionQueue.write(storage, state);
    return new DurableTransitionQueue(storage, state, now);
  }

  private static write(storage: QueueStorage, state: StoredState) {
    try {
      storage.setItem(DURABLE_QUEUE_KEY, JSON.stringify(state));
      storage.setItem(DURABLE_EPOCH_KEY, state.epochId);
    } catch {
      throw new DurableQueueError("storage_unavailable");
    }
  }

  private persist() {
    try {
      // Never rewrite the epoch marker from a live instance. A concurrent
      // revocation must remain authoritative even if queue storage is written.
      if (this.storage.getItem(DURABLE_EPOCH_KEY) !== this.state.epochId
          || this.storage.getItem(DURABLE_QUEUE_KEY) === null) throw new DurableQueueError("epoch_revoked");
      this.storage.setItem(DURABLE_QUEUE_KEY, JSON.stringify(this.state));
      if (this.storage.getItem(DURABLE_EPOCH_KEY) !== this.state.epochId) throw new DurableQueueError("epoch_revoked");
    } catch (error) {
      if (error instanceof DurableQueueError) throw error;
      throw new DurableQueueError("storage_unavailable");
    }
  }

  /** Another tab or reload may have changed the queue: storage is authoritative. */
  private reload() {
    let raw: string | null; let epoch: string | null;
    try { raw = this.storage.getItem(DURABLE_QUEUE_KEY); epoch = this.storage.getItem(DURABLE_EPOCH_KEY); }
    catch { throw new DurableQueueError("storage_unavailable"); }
    // A stale instance must never recreate a revoked queue or erase a new session.
    if (raw === null || epoch !== this.state.epochId) {
      this.state = { ...this.state, items: [] };
      throw new DurableQueueError("epoch_revoked");
    }
    let parsed: StoredState | null = null;
    try { parsed = JSON.parse(raw) as StoredState; } catch { parsed = null; }
    if (!parsed || parsed.epochId !== this.state.epochId || !validScope(parsed.scope) || !sameScope(parsed.scope, this.state.scope)
        || !validItems(parsed.items, this.state.scope)) {
      DurableTransitionQueue.clear(this.storage);
      this.state = { ...this.state, items: [] };
      throw new DurableQueueError("invalid");
    }
    this.state = parsed;
  }

  /** Logout: invalidate the marker independently of queue deletion. */
  static revoke(storage: QueueStorage) {
    let invalidated = false;
    try { storage.setItem(DURABLE_EPOCH_KEY, "revoked"); invalidated = true; } catch { /* try deletion */ }
    try { storage.removeItem(DURABLE_QUEUE_KEY); invalidated = true; } catch { /* marker may already be revoked */ }
    if (!invalidated) throw new DurableQueueError("storage_unavailable");
  }

  static clear(storage: QueueStorage) {
    try { storage.removeItem(DURABLE_QUEUE_KEY); storage.removeItem(DURABLE_EPOCH_KEY); } catch { /* storage unavailable */ }
  }

  get epochId() { return this.state.epochId; }

  /** Reconnect: the queue survives only while the session scope is unchanged. */
  revalidate(scope: DurableScope): boolean {
    this.reload();
    if (!sameScope(this.state.scope, scope)) {
      DurableTransitionQueue.clear(this.storage);
      this.state = { ...this.state, items: [] };
      throw new DurableQueueError("scope_changed");
    }
    this.pruneExpired();
    return true;
  }

  private pruneExpired() {
    const now = this.now();
    const kept = this.state.items.filter(item => now >= item.enqueuedAtMs && now - item.enqueuedAtMs < DURABLE_QUEUE_POLICY.ttlMs);
    if (kept.length !== this.state.items.length) { this.state = { ...this.state, items: kept }; this.persist(); }
  }

  /** Live items; expired ones are removed (no silent resend of stale work). */
  items(): DurableQueueItem[] {
    this.reload();
    this.pruneExpired();
    return this.state.items.map(item => ({ ...item }));
  }

  get(commandId: string): DurableQueueItem | undefined {
    this.reload();
    this.pruneExpired();
    const item = this.state.items.find(entry => entry.commandId === commandId);
    return item ? { ...item } : undefined;
  }

  /**
   * The UUID is generated once and persisted before the first transmission, so a
   * crash or reload keeps the same identifier.
   */
  enqueue(input: Omit<DurableQueueItem, "commandId" | "actorUserId" | "organizationId" | "teamId" | "attempt" | "enqueuedAtMs" | "sentAtMs"> & { commandId?: string }) {
    this.reload();
    this.pruneExpired();
    if (this.state.items.length >= DURABLE_QUEUE_POLICY.maxPending) throw new DurableQueueError("full");
    const item: DurableQueueItem = {
      ...this.state.scope,
      commandId: (input.commandId ?? createCommandId()).toLowerCase(),
      incidentId: input.incidentId,
      nextStatus: input.nextStatus,
      ...(input.expectedStatus === undefined ? {} : { expectedStatus: input.expectedStatus }),

      expectedStatusRevision: input.expectedStatusRevision,
      note: input.note.trim(),
      enqueuedAtMs: this.now(),
      attempt: "pending",
    };
    if (item.expectedStatus === undefined) delete (item as Partial<DurableQueueItem>).expectedStatus;
    if (!validItem(item)) throw new DurableQueueError("invalid");
    if (this.state.items.some(entry => entry.commandId === item.commandId)) throw new DurableQueueError("invalid");
    this.state = { ...this.state, items: [...this.state.items, item] };
    this.persist();
    return { ...item };
  }

  /**
   * Explicit user confirmation is required before every transmission. Returns
   * the descriptor to send; the item stays `sent-unknown` until an authoritative
   * ACK is validated (a lost response must never drop the UUID).
   */
  confirmSend(commandId: string, confirmed: boolean) {
    if (!DURABLE_QUEUE_POLICY.manualConfirmation || confirmed !== true) throw new DurableQueueError("confirmation_required");
    this.reload();
    this.pruneExpired();
    const index = this.state.items.findIndex(entry => entry.commandId === commandId);
    if (index < 0) throw new DurableQueueError("not_found");
    const updated: DurableQueueItem = { ...this.state.items[index], attempt: "sent-unknown", sentAtMs: this.now() };
    const items = [...this.state.items];
    items[index] = updated;
    this.state = { ...this.state, items };
    this.persist();
    const { commandId: id, incidentId, nextStatus, expectedStatus, expectedStatusRevision, note } = updated;
    return { commandId: id, incidentId, nextStatus, ...(expectedStatus ? { expectedStatus } : {}), expectedStatusRevision, expectedAssignedTeamId: updated.teamId, note };
  }

  /**
   * Removes the item only when the ACK proves the original command result.
   * Anything else keeps the UUID for a later, revalidated retry.
   */
  acknowledge(commandId: string, ack: DurableAck) {
    this.reload();
    this.pruneExpired();
    const item = this.state.items.find(entry => entry.commandId === commandId);
    if (!item) throw new DurableQueueError("not_found");
    const ok = ack && typeof ack === "object" && ack.id === item.incidentId && ack.status === item.nextStatus
      && ack.statusRevision === item.expectedStatusRevision + 1
      && item.attempt === "sent-unknown" && ack.assignedTeamId === item.teamId;
    if (!ok) throw new DurableQueueError("ack_mismatch");
    this.state = { ...this.state, items: this.state.items.filter(entry => entry.commandId !== commandId) };
    this.persist();
    return true;
  }
}
