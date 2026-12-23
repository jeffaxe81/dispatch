import { createHash } from "node:crypto";
import { createPool, type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { assetEventFingerprint, eventError, parseAssetInventoryEvent } from "./assetInventoryEventEnvelope";
import type { AssetInventoryEventResult } from "./assetInventoryEventConsumer";
import type { AuditEntry } from "./assetInventoryEventState";

/** Dispatch-owned laboratory database, never the Motor or Central production database. */
export const M15_HOMOLOGATION_SCHEMA = "dispatch_m15_homologation";
export function createM15HomologationPool(connectionUrl: string): Pool {
  try {
    const url = new URL(connectionUrl);
    const hostname = url.hostname === "[::1]" ? "::1" : url.hostname;
    const local = ["127.0.0.1", "localhost", "::1"].includes(hostname);
    const port = Number(url.port || 3306);
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (url.protocol !== "mysql:" || !hostname || url.pathname !== "/" + M15_HOMOLOGATION_SCHEMA ||
        url.search || url.hash || user !== "dispatch_m15_hml" || !password ||
        !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return createPool({
      host: hostname, port, user, password, database: M15_HOMOLOGATION_SCHEMA,
      connectionLimit: 8, waitForConnections: true, queueLimit: 32, connectTimeout: 5000,
      timezone: "Z", multipleStatements: false,
      ...(local ? {} : { ssl: { rejectUnauthorized: true, verifyIdentity: true } }),
    });
  } catch {
    throw new Error("M15 requires a dedicated Dispatch homologation MySQL database and user");
  }
}
function digest(parts: unknown[]): Buffer {
  return createHash("sha256").update(JSON.stringify(parts)).digest();
}
type ReceiptRow = RowDataPacket & { fingerprint: string; result: "processed" | "ignored" | "reserved"; reason: "stale_version" | null };
type ProjectionRow = RowDataPacket & { asset_version: number };
type Outcome = { result: AssetInventoryEventResult } | { error: "asset_event.unsupported_version" | "asset_event.conflict" };

/**
 * All effects are Dispatch-owned homologation metadata; no payload/incident
 * mutation, Motor SQL, remote callbacks, or external I/O inside the transaction.
 * The receipt, monotonic projection and audit commit together. A lost COMMIT
 * acknowledgement is safe to reconcile by resending the original event.
 */
export function createMysqlAssetInventoryConsumer(pool: Pool) {
  async function consume(input: unknown): Promise<AssetInventoryEventResult> {
    const event = parseAssetInventoryEvent(input);
    const fingerprint = assetEventFingerprint(event);
    const eventKey = digest([event.tenantId, event.eventId]);
    const assetKey = digest([event.tenantId, event.assetId]);
    let connection: PoolConnection | undefined;
    let committed = false;
    let reusable = false;
    let outcome: Outcome;
    try {
      connection = await pool.getConnection();
      const db = connection;
      // Refuse a wrongly provisioned non-transactional schema. The runtime
      // account requires no DDL grants; provision the exact SQL separately.
      const [engines] = await db.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND engine='InnoDB' AND table_name IN ('dispatch_m15_event_receipt','dispatch_m15_projection','dispatch_m15_delivery_audit')",
      );
      if (Number(engines[0]?.n) !== 3) throw new Error("M15 schema unavailable");
      await db.beginTransaction();
      async function audit(result: AuditEntry["result"], reason?: "stale_version") {
        const entry: AuditEntry = {
          tenantId: event.tenantId, assetId: event.assetId, eventId: event.eventId,
          eventType: event.eventType, correlationId: event.correlationId, result,
          ...(reason ? { reason } : {}),
        };
        // Multiple retries of the same delivery never multiply its audit row.
        const deliveryKey = digest([event.tenantId, event.eventId, fingerprint, event.correlationId, result, reason ?? null]);
        await db.execute(
          "INSERT INTO dispatch_m15_delivery_audit (delivery_key,event_key,entry_json) VALUES (?,?,?) ON DUPLICATE KEY UPDATE delivery_key=delivery_key",
          [deliveryKey, eventKey, JSON.stringify(entry)],
        );
      }
      if (event.eventVersion !== "1") {
        await audit("rejected");
        outcome = { error: "asset_event.unsupported_version" };
      } else {
        // Insert-or-lock the exact event row, even when two instances receive a
        // brand-new event concurrently. Reservation is never committed alone.
        await db.execute(
          "INSERT INTO dispatch_m15_event_receipt (event_key,fingerprint,result) VALUES (?,?,'reserved') ON DUPLICATE KEY UPDATE event_key=event_key",
          [eventKey, fingerprint],
        );
        const [receipts] = await db.execute<ReceiptRow[]>(
          "SELECT fingerprint,result,reason FROM dispatch_m15_event_receipt WHERE event_key=? FOR UPDATE", [eventKey],
        );
        const receipt = receipts[0];
        if (!receipt) throw new Error("M15 receipt missing");
        if (receipt.fingerprint !== fingerprint) {
          await audit("rejected");
          outcome = { error: "asset_event.conflict" };
        } else if (receipt.result !== "reserved") {
          await audit("duplicate");
          outcome = { result: { status: "duplicate", eventId: event.eventId } };
        } else {
          let status: "processed" | "ignored" = "ignored";
          let reason: "stale_version" | undefined;
          if (event.eventType === "asset.created" || event.eventType === "asset.updated") {
            // Serialize the tenant/asset row across ALL clients, including the
            // initial zero-version row, without a process-local lock.
            await db.execute(
              "INSERT INTO dispatch_m15_projection (asset_key,asset_version,event_key) VALUES (?,0,NULL) ON DUPLICATE KEY UPDATE asset_key=asset_key",
              [assetKey],
            );
            const [projections] = await db.execute<ProjectionRow[]>(
              "SELECT asset_version FROM dispatch_m15_projection WHERE asset_key=? FOR UPDATE", [assetKey],
            );
            if (!projections[0]) throw new Error("M15 projection missing");
            if (projections[0].asset_version >= event.assetVersion) reason = "stale_version";
            else {
              await db.execute(
                "UPDATE dispatch_m15_projection SET asset_version=?,event_key=? WHERE asset_key=?",
                [event.assetVersion, eventKey, assetKey],
              );
              status = "processed";
            }
          }
          await audit(status, reason);
          await db.execute(
            "UPDATE dispatch_m15_event_receipt SET result=?,reason=? WHERE event_key=? AND result='reserved'",
            [status, reason ?? null, eventKey],
          );
          outcome = { result: { status, eventId: event.eventId, ...(reason ? { reason } : {}) } };
        }
      }
      await db.commit();
      committed = true;
      reusable = true;
    } catch {
      // Do not automatically attempt another transaction, including after an
      // ambiguous COMMIT. Destroy the connection rather than returning a
      // potentially open transaction to the pool. An explicit replay decides
      // against the durable receipt (or performs a rolled-back operation).
      if (connection && !committed) {
        try { await connection.rollback(); } catch { /* destroyed below */ }
      }
      throw eventError("asset_event.reconciliation_required", "Confirmação indisponível; reenvie o envelope original");
    } finally {
      if (connection) {
        if (reusable) connection.release();
        else connection.destroy();
      }
    }
    if ("error" in outcome) throw eventError(outcome.error, "Evento incompatível ou conflitante");
    return outcome.result;
  }
  return { consume };
}
