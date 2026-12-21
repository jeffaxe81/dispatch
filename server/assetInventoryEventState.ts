export type AuditEntry = {
  tenantId: string;
  assetId: string;
  eventId: string;
  eventType: string;
  correlationId: string;
  result: "processed" | "duplicate" | "ignored" | "rejected";
  reason?: "stale_version";
};

export type PrimaryAudit = AuditEntry & { result: "processed" | "ignored" };
export type Receipt = {
  fingerprint: string;
  assetKey: string;
  stage: "ready" | "applying" | "pending" | "confirmed";
  audit?: PrimaryAudit;
};

export interface AssetEventState {
  get(key: string): Receipt | undefined;
  reserve(key: string, fingerprint: string, assetKey: string): void;
  startProjection(key: string, assetKey: string, version: number): "apply" | "stale" | "uncertain";
  projectionFailed(key: string): void;
  recordPending(key: string, audit: PrimaryAudit, version?: number): void;
  confirm(key: string): void;
}

export function createMemoryAssetEventState(): AssetEventState {
  const receipts = new Map<string, Receipt>();
  const versions = new Map<string, number>();
  const applying = new Set<string>();
  function at(key: string, stage: Receipt["stage"]): Receipt {
    const row = receipts.get(key);
    if (!row || row.stage !== stage) throw new Error("Invalid inventory receipt transition");
    return row;
  }
  return {
    get(key) {
      const row = receipts.get(key);
      return row && { ...row, ...(row.audit ? { audit: { ...row.audit } } : {}) };
    },
    reserve(key, fingerprint, assetKey) {
      if (receipts.has(key)) throw new Error("Inventory receipt already exists");
      receipts.set(key, { fingerprint, assetKey, stage: "ready" });
    },
    startProjection(key, assetKey, version) {
      if (applying.has(assetKey)) return "uncertain";
      if ((versions.get(assetKey) ?? 0) >= version) return "stale";
      const row = at(key, "ready");
      if (row.assetKey !== assetKey) throw new Error("Invalid inventory asset key");
      row.stage = "applying";
      applying.add(assetKey);
      return "apply";
    },
    projectionFailed(key) {
      const row = at(key, "applying");
      row.stage = "ready";
      applying.delete(row.assetKey);
    },
    recordPending(key, audit, version) {
      const row = at(key, version === undefined ? "ready" : "applying");
      if (version !== undefined) {
        versions.set(row.assetKey, Math.max(versions.get(row.assetKey) ?? 0, version));
        applying.delete(row.assetKey);
      }
      row.stage = "pending";
      row.audit = { ...audit };
    },
    confirm(key) {
      const row = at(key, "pending");
      row.stage = "confirmed";
      delete row.audit;
    },
  };
}
