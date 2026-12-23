import { assetEventFingerprint, eventError, parseAssetInventoryEvent, type AssetInventoryEvent } from "./assetInventoryEventEnvelope";
import { createMemoryAssetEventState, type AssetEventState, type AuditEntry, type PrimaryAudit } from "./assetInventoryEventState";

export type { AssetInventoryEvent } from "./assetInventoryEventEnvelope";

type Projection = {
  tenantId: string;
  assetId: string;
  assetVersion: number;
  eventId: string;
  eventType: string;
  occurredAt: string;
  payload: Record<string, unknown>;
};

type Dependencies = {
  upsertProjection: (projection: Projection) => Promise<void> | void;
  audit: (entry: AuditEntry) => Promise<void> | void;
  mutateIncidentState?: (...args: unknown[]) => Promise<void> | void;
  state?: AssetEventState;
};

export type AssetInventoryEventResult = {
  status: "processed" | "duplicate" | "ignored";
  eventId: string;
  reason?: "stale_version";
};

/** Only raise this when the sink has authoritative proof no effect committed.
 * A timeout, disconnect, or ordinary Error is NOT such proof. */
export class ProjectionNotAppliedError extends Error {}

const SUPPORTED_ENVELOPE_VERSION = "1";
const PROJECTION_EVENT_TYPES = new Set(["asset.created", "asset.updated"]);

function keyedLock() {
  const inFlight = new Map<string, Promise<void>>();
  return async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = inFlight.get(key);
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    inFlight.set(key, current);
    if (previous) await previous;
    try { return await work(); }
    finally {
      release();
      if (inFlight.get(key) === current) inFlight.delete(key);
    }
  };
}

// Consumers using the very same state object must share locks. Distinct
// processes use the dedicated MySQL transaction or the exclusive local file.
const locksByState = new WeakMap<AssetEventState, { lockEvent: ReturnType<typeof keyedLock>; lockAsset: ReturnType<typeof keyedLock> }>();
function stateLocks(state: AssetEventState) {
  let locks = locksByState.get(state);
  if (!locks) {
    locks = { lockEvent: keyedLock(), lockAsset: keyedLock() };
    locksByState.set(state, locks);
  }
  return locks;
}

function auditEntry(event: AssetInventoryEvent, result: AuditEntry["result"]): AuditEntry {
  return { tenantId: event.tenantId, assetId: event.assetId, eventId: event.eventId,
    eventType: event.eventType, correlationId: event.correlationId, result };
}

/**
 * M15 keeps only integration receipts and version metadata. The caller must
 * supply an idempotent projection/audit sink for lost external acknowledgements.
 * Local locks are per state object; a durable state survives restart but is not
 * a distributed transaction with an external sink.
 */
export function createAssetInventoryEventConsumer(dependencies: Dependencies) {
  const state = dependencies.state ?? createMemoryAssetEventState();
  const { lockEvent, lockAsset } = stateLocks(state);

  return {
    async consume(input: unknown): Promise<AssetInventoryEventResult> {
      const event = parseAssetInventoryEvent(input);
      if (event.eventVersion !== SUPPORTED_ENVELOPE_VERSION) {
        await dependencies.audit(auditEntry(event, "rejected"));
        throw eventError("asset_event.unsupported_version", "Versão de envelope não suportada");
      }
      const key = JSON.stringify([event.tenantId, event.eventId]);
      const assetKey = JSON.stringify([event.tenantId, event.assetId]);
      const fingerprint = assetEventFingerprint(event);
      return lockEvent<AssetInventoryEventResult>(key, async () => {
        let receipt = state.get(key);
        if (receipt && receipt.fingerprint !== fingerprint) {
          await dependencies.audit(auditEntry(event, "rejected"));
          throw eventError("asset_event.conflict", "Identificador de evento reutilizado com conteúdo diferente");
        }
        if (receipt?.stage === "confirmed") {
          await dependencies.audit(auditEntry(event, "duplicate"));
          return { status: "duplicate", eventId: event.eventId };
        }
        if (!receipt) {
          state.reserve(key, fingerprint, assetKey);
          receipt = state.get(key);
        }
        if (!receipt) throw new Error("Inventory receipt unavailable");

        if (receipt.stage !== "pending") {
          const isProjection = PROJECTION_EVENT_TYPES.has(event.eventType);
          if (!isProjection) {
            state.recordPending(key, { ...auditEntry(event, "ignored"), result: "ignored" });
          } else {
            // Serialize different versions of the same tenant/asset, not just
            // replays of a single event. Update the watermark before audit.
            await lockAsset(assetKey, async () => {
              const decision = state.startProjection(key, assetKey, event.assetVersion);
              if (decision === "uncertain") {
                throw eventError("asset_event.reconciliation_required", "Projeção pendente de reconciliação");
              }
              if (decision === "stale") {
                state.recordPending(key, { ...auditEntry(event, "ignored"), result: "ignored", reason: "stale_version" });
                return;
              }
              try {
                await dependencies.upsertProjection({
                  tenantId: event.tenantId, assetId: event.assetId, assetVersion: event.assetVersion,
                  eventId: event.eventId, eventType: event.eventType, occurredAt: event.occurredAt,
                  payload: event.payload,
                });
              } catch (error) {
                if (error instanceof ProjectionNotAppliedError) {
                  state.projectionFailed(key);
                  throw error;
                }
                // The sink may have committed and lost its acknowledgement.
                // Preserve applying across retries/restarts; never blind replay.
                throw eventError("asset_event.reconciliation_required", "Resultado da projeção não confirmado");
              }
              state.recordPending(key, { ...auditEntry(event, "processed"), result: "processed" }, event.assetVersion);
            });
          }
        }

        const primaryAudit: PrimaryAudit | undefined = state.get(key)?.audit;
        if (!primaryAudit) throw new Error("Inventory primary audit unavailable");
        await dependencies.audit({ ...primaryAudit });
        state.confirm(key);
        return { status: primaryAudit.result, eventId: primaryAudit.eventId,
          ...(primaryAudit.reason ? { reason: primaryAudit.reason } : {}) };
      });
    },
  };
}

