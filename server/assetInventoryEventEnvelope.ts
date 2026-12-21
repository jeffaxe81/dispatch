import { createHash } from "node:crypto";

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

export function eventError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function invalid(): never {
  throw eventError("asset_event.invalid", "Envelope de evento de ativo inválido");
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function identifier(value: unknown, min: number, max: number): string {
  if (typeof value !== "string" || value.length < min || value.length > max ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) invalid();
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string") invalid();
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!m || !Number.isFinite(Date.parse(value))) invalid();
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]! ||
      hour > 23 || minute > 59 || second > 59 ||
      (m[7] !== undefined && (Number(m[7]) > 23 || Number(m[8]) > 59))) invalid();
  return value;
}

// Canonical JSON preserves array order but not object insertion order. Bound
// recursion and node count before hashing to handle hostile in-process input.
function canonicalPayload(payload: unknown): Record<string, unknown> {
  if (!plain(payload)) invalid();
  let nodes = 0;
  const visit = (value: unknown, depth: number): unknown => {
    if (++nodes > 100_000 || depth > 64) invalid();
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (let i = 0; i < value.length; i++) result.push(visit(value[i], depth + 1));
      return result;
    }
    if (!plain(value)) invalid();
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, visit(value[key], depth + 1)]));
  };
  return visit(payload, 0) as Record<string, unknown>;
}

const fields = ["eventId", "eventType", "eventVersion", "tenantId", "assetId", "assetVersion", "correlationId", "occurredAt", "payload"];

// M15 consumes the published Motor outbox shape, not the separate M0
// future-facing envelopeVersion/producer schema. Limits mirror Motor columns.
export function parseAssetInventoryEvent(input: unknown): AssetInventoryEvent {
  if (!plain(input) || Object.keys(input).length !== fields.length ||
      !fields.every(field => Object.hasOwn(input, field))) invalid();
  const eventId = identifier(input.eventId, 1, 300);
  const eventType = identifier(input.eventType, 1, 64);
  if (!/^[a-z][a-z0-9._-]*$/.test(eventType)) invalid();
  const eventVersion = identifier(input.eventVersion, 1, 16);
  const tenantId = identifier(input.tenantId, 1, 128);
  const assetId = identifier(input.assetId, 1, 128);
  const correlationId = identifier(input.correlationId, 8, 160);
  if (typeof input.assetVersion !== "number" || !Number.isSafeInteger(input.assetVersion) ||
      input.assetVersion < 1 || input.assetVersion > 2_147_483_647) invalid();
  const occurredAt = timestamp(input.occurredAt);
  const payload = canonicalPayload(input.payload);
  // The actual Motor includes these fields; the existing harness may omit them.
  if ((Object.hasOwn(payload, "assetId") && payload.assetId !== assetId) ||
      (Object.hasOwn(payload, "version") && payload.version !== input.assetVersion)) invalid();
  return { eventId, eventType, eventVersion, tenantId, assetId, assetVersion: input.assetVersion, correlationId, occurredAt, payload };
}

export function assetEventFingerprint(event: AssetInventoryEvent): string {
  // A new delivery may carry a new correlation ID; immutable event content
  // (including the original timestamp) must otherwise match.
  return createHash("sha256").update(JSON.stringify([
    event.eventId, event.eventType, event.eventVersion, event.tenantId, event.assetId,
    event.assetVersion, event.occurredAt, event.payload,
  ])).digest("hex");
}
