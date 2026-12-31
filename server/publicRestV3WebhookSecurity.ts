import { createHmac, timingSafeEqual } from "node:crypto";
import { redactSecretsForLog } from "../shared/logRedaction";

/**
 * Issue #254 (V3) + R076 + R077 — Segurança de webhooks assinados (HMAC-SHA256),
 * antirreplay por timestamp/deliveryId, retentativa controlada e logs sanitizados.
 */
export const WEBHOOK_SIGNATURE_VERSION = "v1" as const;
export const DEFAULT_WEBHOOK_REPLAY_TOLERANCE_SECONDS = 300;
export const DELIVERY_ID_RE = /^[A-Za-z0-9._:-]{16,128}$/;

export function signWebhookPayload(input: {
  secret: string;
  timestampSeconds: number;
  deliveryId: string;
  payload: string;
}): string {
  if (Buffer.byteLength(input.secret, "utf8") < 24) {
    throw new Error("Segredo HMAC do webhook deve conter ao menos 24 bytes.");
  }
  if (!Number.isSafeInteger(input.timestampSeconds) || input.timestampSeconds <= 0) {
    throw new Error("Timestamp do webhook inválido.");
  }
  if (!DELIVERY_ID_RE.test(input.deliveryId)) {
    throw new Error("Identificador de entrega (deliveryId) do webhook inválido.");
  }
  const canonical = `${input.timestampSeconds}.${input.deliveryId}.${input.payload}`;
  const digest = createHmac("sha256", input.secret).update(canonical, "utf8").digest("hex");
  return `${WEBHOOK_SIGNATURE_VERSION}=${digest}`;
}

export type WebhookVerificationResult =
  | { ok: true; deliveryId: string; timestampSeconds: number }
  | {
      ok: false;
      reason:
        | "MISSING_HEADERS"
        | "INVALID_DELIVERY_ID"
        | "INVALID_TIMESTAMP"
        | "TIMESTAMP_OUT_OF_WINDOW"
        | "INVALID_SIGNATURE_FORMAT"
        | "SIGNATURE_MISMATCH"
        | "DUPLICATE_DELIVERY";
    };

export function verifyWebhookSignature(input: {
  secret: string;
  timestampHeader: string | undefined;
  deliveryIdHeader: string | undefined;
  signatureHeader: string | undefined;
  payload: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
  seenDeliveryIds?: Set<string>;
}): WebhookVerificationResult {
  if (!input.timestampHeader || !input.deliveryIdHeader || !input.signatureHeader) {
    return { ok: false, reason: "MISSING_HEADERS" };
  }
  const deliveryId = input.deliveryIdHeader.trim();
  if (!DELIVERY_ID_RE.test(deliveryId)) {
    return { ok: false, reason: "INVALID_DELIVERY_ID" };
  }
  if (!/^\d{10,12}$/.test(input.timestampHeader.trim())) {
    return { ok: false, reason: "INVALID_TIMESTAMP" };
  }
  const timestampSeconds = Number(input.timestampHeader.trim());
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = Math.max(10, Math.min(input.toleranceSeconds ?? DEFAULT_WEBHOOK_REPLAY_TOLERANCE_SECONDS, 600));
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    return { ok: false, reason: "TIMESTAMP_OUT_OF_WINDOW" };
  }
  const match = /^v1=([a-f0-9]{64})$/.exec(input.signatureHeader.trim());
  if (!match) {
    return { ok: false, reason: "INVALID_SIGNATURE_FORMAT" };
  }

  const expected = signWebhookPayload({
    secret: input.secret,
    timestampSeconds,
    deliveryId,
    payload: input.payload,
  });
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(input.signatureHeader.trim(), "utf8");
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, reason: "SIGNATURE_MISMATCH" };
  }

  // R076: Idempotent replay defense by deliveryId after signature validation.
  if (input.seenDeliveryIds) {
    if (input.seenDeliveryIds.has(deliveryId)) {
      return { ok: false, reason: "DUPLICATE_DELIVERY" };
    }
    input.seenDeliveryIds.add(deliveryId);
  }

  return { ok: true, deliveryId, timestampSeconds };
}

/**
 * Controlled deterministic retry schedule for outbound webhooks.
 * Returns null once maxAttempts is reached so delivery stops and routes to DLQ.
 */
export function computeControlledRetryDelayMs(
  attempt: number,
  options?: { baseDelayMs?: number; maxDelayMs?: number; maxAttempts?: number },
): number | null {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 5);
  if (!Number.isInteger(attempt) || attempt < 1 || attempt >= maxAttempts) return null;
  const baseDelayMs = Math.max(500, options?.baseDelayMs ?? 2_000);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 60_000);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
}

/** R077: Guarantee webhook secrets, HMAC signatures and PII are never leaked to delivery logs. */
export function sanitizeWebhookDeliveryLog(record: Record<string, unknown>): Record<string, unknown> {
  return redactSecretsForLog(record) as Record<string, unknown>;
}
