import { createHash } from "node:crypto";

export const F284_LAB_POLICY = Object.freeze({
  receiptWindowMs: 24 * 60 * 60 * 1000,
  queueTtlMs: 15 * 60 * 1000,
  maxPending: 10,
  operation: "incidents.transition",
  manualConfirmation: true,
  purgeEnabled: false,
  allowedNextStatuses: Object.freeze(["em_atendimento", "pausada", "concluida"] as const),
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const STATUSES = new Set(["triagem","aguardando_despacho","despachada","aceita","em_atendimento","pausada","concluida","cancelada"]);
const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647;

type CommandInput = {
  commandId: unknown; incidentId: unknown; expectedStatus?: unknown; expectedStatusRevision: unknown;
  expectedAssignedTeamId?: unknown; nextStatus: unknown; note: unknown;
};
/** Must be formed exclusively from an authenticated, currently authorized write boundary. */
type BoundScope = { actorUserId: number; organizationId: number; teamId: number; sessionHash: string };

export type PreparedIncidentTransitionCommand = BoundScope & {
  commandId: string; incidentId: number; payloadHash: string;
  expectedStatusRevision: number; nextStatus: string;
};

type StoredReceipt = Omit<PreparedIncidentTransitionCommand, "actorUserId" | "expectedStatusRevision" | "nextStatus"> & {
  actorUserId: number | null; resultStatus: string; resultStatusRevision: number;
  resultResponsibleAgentId: number | null;
};

/** Canonical command descriptor. No persistence, authorization or runtime registration. */
export function prepareIncidentTransitionCommand(input: CommandInput, scope: BoundScope): PreparedIncidentTransitionCommand {
  if (typeof input.commandId !== "string" || !UUID_V4.test(input.commandId)
      || !positive(input.incidentId) || !positive(input.expectedStatusRevision)
      || input.expectedStatusRevision === 2147483647
      || typeof input.nextStatus !== "string" || !STATUSES.has(input.nextStatus)
      || (input.expectedStatus !== undefined && (typeof input.expectedStatus !== "string" || !STATUSES.has(input.expectedStatus)))
      || (input.expectedAssignedTeamId !== undefined && input.expectedAssignedTeamId !== null && !positive(input.expectedAssignedTeamId))
      || typeof input.note !== "string") {
    throw new Error("Comando de transição inválido.");
  }
  const note = input.note.trim();
  if (note.length < 3 || note.length > 1000 || !positive(scope.actorUserId)
      || !positive(scope.organizationId) || !positive(scope.teamId)
      || typeof scope.sessionHash !== "string" || !HASH.test(scope.sessionHash)) {
    throw new Error("Comando de transição inválido.");
  }
  const canonical = JSON.stringify({
    operation: F284_LAB_POLICY.operation,
    incidentId: input.incidentId,
    expectedStatus: input.expectedStatus === undefined ? ["absent"] : ["value", input.expectedStatus],
    expectedStatusRevision: input.expectedStatusRevision,
    expectedAssignedTeamId: input.expectedAssignedTeamId === undefined ? ["absent"] : ["value", input.expectedAssignedTeamId],
    nextStatus: input.nextStatus,
    note,
  });
  return {
    actorUserId: scope.actorUserId, organizationId: scope.organizationId, teamId: scope.teamId, sessionHash: scope.sessionHash,
    commandId: input.commandId, incidentId: input.incidentId, expectedStatusRevision: input.expectedStatusRevision,
    nextStatus: input.nextStatus, payloadHash: createHash("sha256").update(canonical).digest("hex"),
  };
}

/**
 * This pure decision is NOT authorization. Only call after current session,
 * permission, tenant, team and incident ownership have been verified under lock.
 * A conflicting receipt must never be returned to the caller.
 */
export function classifyIncidentTransitionReceipt(command: PreparedIncidentTransitionCommand, receipt: StoredReceipt | null) {
  if (receipt === null) return { kind: "new" as const };
  if (receipt.commandId !== command.commandId || receipt.actorUserId !== command.actorUserId
      || receipt.organizationId !== command.organizationId || receipt.teamId !== command.teamId
      || receipt.sessionHash !== command.sessionHash || receipt.incidentId !== command.incidentId
      || receipt.payloadHash !== command.payloadHash || receipt.resultStatus !== command.nextStatus
      || receipt.resultStatusRevision !== command.expectedStatusRevision + 1
      || (receipt.resultResponsibleAgentId !== null && !positive(receipt.resultResponsibleAgentId))) {
    return { kind: "conflict" as const };
  }
  return {
    kind: "replay" as const,
    ack: {
      id: receipt.incidentId, status: receipt.resultStatus, statusRevision: receipt.resultStatusRevision,
      responsibleAgentId: receipt.resultResponsibleAgentId, assignedTeamId: receipt.teamId, replayed: true as const,
    },
  };
}

type ReceiptDecision = ReturnType<typeof classifyIncidentTransitionReceipt>;
type AppliedAck = { id: number; status: string; statusRevision: number; responsibleAgentId: number | null; assignedTeamId: number; replayed: false };

type AuthorizedTransitionTransaction = {
  /** Revalidate and lock actor, session, permission, tenant, incident and current team before lookup. */
  authorizeAndLock(): Promise<PreparedIncidentTransitionCommand>;
  findReceipt(commandId: string): Promise<StoredReceipt | null>;
  /** Existing CAS, closure form gate, transition, event and audit; all inside this transaction. */
  apply(command: PreparedIncidentTransitionCommand): Promise<AppliedAck>;
  insertReceipt(receipt: StoredReceipt): Promise<void>;
};

type TransactionStore = {
  transaction<T>(work: (tx: AuthorizedTransitionTransaction) => Promise<T>): Promise<T>;
  /** Only true for duplicate of the global command_id constraint, never generic database errors. */
  isCommandCollision(error: unknown): boolean;
};

/**
 * Laboratory transaction orchestration. A duplicate INSERT escapes the first
 * transaction so ALL losing effects roll back. Recovery opens a new transaction,
 * reauthorizes and reads the winner; never retries or applies a mutation there.
 * The production router/store are deliberately not connected by this module.
 */
export async function runDurableIncidentTransition(store: TransactionStore): Promise<ReceiptDecision | {kind: "applied"; ack: AppliedAck}> {
  try {
    return await store.transaction(async tx => {
      const command = await tx.authorizeAndLock();
      const decision = classifyIncidentTransitionReceipt(command, await tx.findReceipt(command.commandId));
      if (decision.kind !== "new") return decision;
      const ack = await tx.apply(command);
      const stored: StoredReceipt = {
        commandId: command.commandId, incidentId: command.incidentId, payloadHash: command.payloadHash,
        actorUserId: command.actorUserId, organizationId: command.organizationId, teamId: command.teamId,
        sessionHash: command.sessionHash, resultStatus: ack.status, resultStatusRevision: ack.statusRevision,
        resultResponsibleAgentId: ack.responsibleAgentId,
      };
      if (ack.id !== command.incidentId || ack.assignedTeamId !== command.teamId
          || classifyIncidentTransitionReceipt(command, stored).kind !== "replay") {
        throw new Error("Resultado da transição não confirmado.");
      }
      // Never catch insertion errors inside the transaction.
      await tx.insertReceipt(stored);
      return { kind: "applied" as const, ack };
    });
  } catch (error) {
    if (!store.isCommandCollision(error)) throw error;
    return store.transaction(async tx => {
      const command = await tx.authorizeAndLock();
      const decision = classifyIncidentTransitionReceipt(command, await tx.findReceipt(command.commandId));
      // Missing winner is not success; fail closed without a second mutation.
      return decision.kind === "new" ? { kind: "conflict" as const } : decision;
    });
  }
}
