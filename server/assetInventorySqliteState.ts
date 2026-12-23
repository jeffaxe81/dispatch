import { closeSync, constants, fstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import type { AssetEventState, PrimaryAudit, Receipt } from "./assetInventoryEventState";

// Load the Node 24 builtin through the native loader: the Vite/Vitest resolver
// otherwise resolves node:sqlite as a nonexistent userland package.
const requireBuiltin = createRequire(import.meta.url);

type ReceiptRow = { fingerprint: string; asset_key: string; stage: Receipt["stage"]; audit_json: string | null };

/**
 * Dispatch-owned local homologation ledger. It never connects to the Motor
 * database, and stores only immutable fingerprints, version watermarks and
 * pending audit metadata (not asset payloads). One dedicated persistent file
 * is required. A projection interrupted before its receipt is recorded stays
 * in applying and must be reconciled rather than blindly replayed.
 */
export function createSqliteAssetEventState(filename: string): AssetEventState & { close(): void } {
  if (!isAbsolute(filename) || !filename.endsWith(".sqlite")) {
    throw new Error("Inventory event state requires an absolute dedicated .sqlite file");
  }
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const fd = openSync(filename, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("Inventory event state requires a private regular file");
  } finally { closeSync(fd); }

  const { DatabaseSync } = requireBuiltin("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(filename);
  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  try {
    // A SQLite ledger is for ONE process only. Hold the database lock until
    // close/crash so two runtimes cannot concurrently recover one audit.
    // Multiple Central instances must select the shared MySQL mode.
    db.exec("PRAGMA busy_timeout=5000; PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
    transaction(() => {
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (version === 0) {
        if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get()) {
          throw new Error("Inventory event state must use a dedicated database");
        }
        db.exec(`
          CREATE TABLE event_receipt (
            event_key TEXT PRIMARY KEY NOT NULL,
            fingerprint TEXT NOT NULL,
            asset_key TEXT NOT NULL,
            stage TEXT NOT NULL CHECK(stage IN ('ready','applying','pending','confirmed')),
            audit_json TEXT,
            CHECK((stage='pending' AND audit_json IS NOT NULL) OR (stage<>'pending' AND audit_json IS NULL))
          );
          CREATE UNIQUE INDEX single_applying_asset ON event_receipt(asset_key) WHERE stage='applying';
          CREATE TABLE asset_watermark (asset_key TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL CHECK(version>0));
          PRAGMA user_version=1;
        `);
      } else if (version !== 1) throw new Error("Unsupported inventory event state schema");
    });
    const select = db.prepare("SELECT fingerprint, asset_key, stage, audit_json FROM event_receipt WHERE event_key=?");
    const reserve = db.prepare("INSERT INTO event_receipt(event_key,fingerprint,asset_key,stage) VALUES(?,?,?,'ready')");
    const applying = db.prepare("SELECT 1 FROM event_receipt WHERE asset_key=? AND stage='applying' LIMIT 1");
    const watermark = db.prepare("SELECT version FROM asset_watermark WHERE asset_key=?");
    const start = db.prepare("UPDATE event_receipt SET stage='applying' WHERE event_key=? AND asset_key=? AND stage='ready'");
    const fail = db.prepare("UPDATE event_receipt SET stage='ready' WHERE event_key=? AND stage='applying'");
    const pending = db.prepare("UPDATE event_receipt SET stage='pending', audit_json=? WHERE event_key=? AND stage=?");
    const bump = db.prepare("INSERT INTO asset_watermark(asset_key,version) VALUES(?,?) ON CONFLICT(asset_key) DO UPDATE SET version=max(version,excluded.version)");
    const confirm = db.prepare("UPDATE event_receipt SET stage='confirmed',audit_json=NULL WHERE event_key=? AND stage='pending'");
    function changed(result: { changes: number | bigint }): void {
      if (Number(result.changes) !== 1) throw new Error("Invalid inventory receipt transition");
    }
    function row(key: string): ReceiptRow | undefined {
      return select.get(key) as unknown as ReceiptRow | undefined;
    }
    return {
      get(key) {
        const found = row(key);
        return found && { fingerprint: found.fingerprint, assetKey: found.asset_key, stage: found.stage,
          ...(found.audit_json === null ? {} : { audit: JSON.parse(found.audit_json) as PrimaryAudit }) };
      },
      reserve(key, fingerprint, assetKey) { reserve.run(key, fingerprint, assetKey); },
      startProjection(key, assetKey, version) {
        return transaction<"apply" | "stale" | "uncertain">(() => {
          if (applying.get(assetKey)) return "uncertain";
          if (Number(watermark.get(assetKey)?.version ?? 0) >= version) return "stale";
          changed(start.run(key, assetKey));
          return "apply";
        });
      },
      projectionFailed(key) { changed(fail.run(key)); },
      recordPending(key, audit, version) {
        transaction(() => {
          const found = row(key);
          if (!found) throw new Error("Inventory receipt unavailable");
          changed(pending.run(JSON.stringify(audit), key, version === undefined ? "ready" : "applying"));
          if (version !== undefined) bump.run(found.asset_key, version);
        });
      },
      confirm(key) { changed(confirm.run(key)); },
      close() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

