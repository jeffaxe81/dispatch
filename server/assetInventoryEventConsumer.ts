export type AssetInventoryEvent = {
  eventId: string;
  eventType: string;
  eventVersion: string;
  tenantId: string;
  assetId: string;
  assetVersion: number;
  correlationId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
};

type Projection = {
  tenantId: string;
  assetId: string;
  assetVersion: number;
  eventId: string;
  eventType: string;
  occurredAt: string;
  payload: Record<string, unknown>;
};

type AuditEntry = {
  tenantId: string;
  assetId: string;
  eventId: string;
  eventType: string;
  correlationId: string;
  result: "processed" | "duplicate" | "ignored" | "rejected";
};

type Dependencies = {
  upsertProjection: (projection: Projection) => Promise<void> | void;
  audit: (entry: AuditEntry) => Promise<void> | void;
  mutateIncidentState?: (...args: unknown[]) => Promise<void> | void;
};

export type AssetInventoryEventResult = {
  status: "processed" | "duplicate" | "ignored";
  eventId: string;
};

const SUPPORTED_ENVELOPE_VERSION = "1";
const PROJECTION_EVENT_TYPES = new Set(["asset.created", "asset.updated"]);

function eventError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function validateEnvelope(event: AssetInventoryEvent) {
  if (!event || typeof event !== "object") {
    throw eventError("asset_event.invalid", "Evento de ativo inválido");
  }
  if (!event.eventId || !event.tenantId || !event.assetId || !event.correlationId) {
    throw eventError("asset_event.invalid", "Envelope de evento incompleto");
  }
  if (!Number.isInteger(event.assetVersion) || event.assetVersion < 1) {
    throw eventError("asset_event.invalid", "Versão do ativo inválida");
  }
}

/**
 * Consumidor M15. Mantém apenas uma projeção autorizada do contexto do ativo.
 * Não recebe dependência para alterar estado crítico da ocorrência de forma automática.
 * A exclusão concorrente e os recibos são locais à instância e voláteis.
 * Um adaptador durável deve garantir atomicidade/idempotência de efeitos externos,
 * inclusive em falhas de confirmação e entre reinicializações/instâncias.
 */
export function createAssetInventoryEventConsumer(dependencies: Dependencies) {
  // The projection and the audit are separate dependency calls. Remember the
  // completed projection (or ignored decision) before attempting its audit.
  // A retry can repair a failed primary audit without applying the projection
  // again or falsely acknowledging it as a duplicate.
  type PrimaryAudit = AuditEntry & { result: "processed" | "ignored" };
  const processed = new Set<string>();
  const pendingAudits = new Map<string, PrimaryAudit>();
  // Reserve the event key synchronously before any I/O. Queued deliveries
  // re-check deduplication after the active delivery has completely settled.
  // Different tenant/event keys remain independent.
  const inFlight = new Map<string, Promise<void>>();

  async function withEventLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = inFlight.get(key);
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    inFlight.set(key, current);
    if (previous) await previous;
    try {
      return await work();
    } finally {
      release();
      if (inFlight.get(key) === current) inFlight.delete(key);
    }
  }

  return {
    async consume(event: AssetInventoryEvent): Promise<AssetInventoryEventResult> {
      validateEnvelope(event);

      if (event.eventVersion !== SUPPORTED_ENVELOPE_VERSION) {
        await dependencies.audit({
          tenantId: event.tenantId,
          assetId: event.assetId,
          eventId: event.eventId,
          eventType: event.eventType,
          correlationId: event.correlationId,
          result: "rejected",
        });
        throw eventError("asset_event.unsupported_version", `Versão de envelope não suportada: ${event.eventVersion}`);
      }

      const deduplicationKey = JSON.stringify([event.tenantId, event.eventId]);
      return withEventLock<AssetInventoryEventResult>(deduplicationKey, async () => {
        if (processed.has(deduplicationKey)) {
          await dependencies.audit({
            tenantId: event.tenantId,
            assetId: event.assetId,
            eventId: event.eventId,
            eventType: event.eventType,
            correlationId: event.correlationId,
            result: "duplicate",
          });
          return { status: "duplicate", eventId: event.eventId };
        }

        let primaryAudit = pendingAudits.get(deduplicationKey);
        if (!primaryAudit) {
          const result = PROJECTION_EVENT_TYPES.has(event.eventType) ? "processed" : "ignored";
          primaryAudit = {
            tenantId: event.tenantId,
            assetId: event.assetId,
            eventId: event.eventId,
            eventType: event.eventType,
            correlationId: event.correlationId,
            result,
          };
          if (result === "processed") {
            await dependencies.upsertProjection({
              tenantId: event.tenantId,
              assetId: event.assetId,
              assetVersion: event.assetVersion,
              eventId: event.eventId,
              eventType: event.eventType,
              occurredAt: event.occurredAt,
              payload: { ...event.payload },
            });
          }
          // Only a successfully returned projection (or an ignored event) can
          // advance to this phase. A failed audit must never erase this receipt.
          pendingAudits.set(deduplicationKey, primaryAudit);
        }

        // Repeat only the original audit, with its original identity and
        // correlation. Do not report success until it has acknowledged.
        // If a sink can commit then throw, it must be idempotent for this
        // identity/result; these in-memory receipts do not make remote
        // effects atomic or survive restarts.
        await dependencies.audit({ ...primaryAudit });
        processed.add(deduplicationKey);
        pendingAudits.delete(deduplicationKey);
        return { status: primaryAudit.result, eventId: primaryAudit.eventId };
      });
    },
  };
}
