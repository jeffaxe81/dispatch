import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSqliteAssetEventState } from "./assetInventorySqliteState";
import { createAssetInventoryEventConsumer } from "./assetInventoryEventConsumer";
import { assetEventFingerprint, parseAssetInventoryEvent } from "./assetInventoryEventEnvelope";

const event = {
  eventId: "fixture-event-2", eventType: "asset.updated", eventVersion: "1", tenantId: "fixture-tenant",
  assetId: "fixture-asset", assetVersion: 2, correlationId: "fixture-correlation",
  occurredAt: "2026-12-21T00:00:00.000Z", payload: { status: "fixture" },
};

async function withFile(work: (file: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "inventory-state-"));
  try { await work(join(dir, "receipts.sqlite")); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

describe("durable M15 state (F06)", () => {
  it("preserves confirmed receipts, fingerprints and version watermarks across reopen", async () => {
    await withFile(async file => {
      const writes = vi.fn();
      let state = createSqliteAssetEventState(file);
      try {
        await createAssetInventoryEventConsumer({ state, upsertProjection: writes, audit: vi.fn() }).consume(event);
      } finally { state.close(); }
      expect(statSync(file).mode & 0o077).toBe(0);
      state = createSqliteAssetEventState(file);
      try {
        const consumer = createAssetInventoryEventConsumer({ state, upsertProjection: writes, audit: vi.fn() });
        await expect(consumer.consume(event)).resolves.toMatchObject({ status: "duplicate" });
        await expect(consumer.consume({ ...event, payload: { status: "different" } })).rejects.toMatchObject({ code: "asset_event.conflict" });
        await expect(consumer.consume({ ...event, eventId: "fixture-old", assetVersion: 1 })).resolves.toMatchObject({ status: "ignored", reason: "stale_version" });
        expect(writes).toHaveBeenCalledTimes(1);
      } finally { state.close(); }
    });
  });

  it("repairs a pending audit after reopening the file without reprojecting", async () => {
    await withFile(async file => {
      const writes = vi.fn();
      let state = createSqliteAssetEventState(file);
      try {
        await expect(createAssetInventoryEventConsumer({ state, upsertProjection: writes, audit: vi.fn().mockRejectedValue(new Error("fixture audit failed")) }).consume(event)).rejects.toThrow("fixture audit failed");
      } finally { state.close(); }
      state = createSqliteAssetEventState(file);
      try {
        const audit = vi.fn();
        const consumer = createAssetInventoryEventConsumer({ state, upsertProjection: writes, audit });
        await expect(consumer.consume({ ...event, correlationId: "fixture-retry-correlation" })).resolves.toMatchObject({ status: "processed" });
        expect(audit).toHaveBeenCalledWith(expect.objectContaining({ correlationId: event.correlationId, result: "processed" }));
        await expect(consumer.consume(event)).resolves.toMatchObject({ status: "duplicate" });
        expect(writes).toHaveBeenCalledTimes(1);
      } finally { state.close(); }
    });
  });

  it("fails closed after an interrupted projection instead of blindly reapplying it or an older version", async () => {
    await withFile(async file => {
      const key = JSON.stringify([event.tenantId, event.eventId]);
      const assetKey = JSON.stringify([event.tenantId, event.assetId]);
      let state = createSqliteAssetEventState(file);
      try {
        state.reserve(key, assetEventFingerprint(parseAssetInventoryEvent(event)), assetKey);
        expect(state.startProjection(key, assetKey, event.assetVersion)).toBe("apply");
        // Simulate the persisted point where the external outcome is unknown.
      } finally { state.close(); }
      state = createSqliteAssetEventState(file);
      try {
        const writes = vi.fn();
        const consumer = createAssetInventoryEventConsumer({ state, upsertProjection: writes, audit: vi.fn() });
        await expect(consumer.consume(event)).rejects.toMatchObject({ code: "asset_event.reconciliation_required" });
        await expect(consumer.consume({ ...event, eventId: "fixture-old", assetVersion: 1 })).rejects.toMatchObject({ code: "asset_event.reconciliation_required" });
        expect(writes).not.toHaveBeenCalled();
        await expect(consumer.consume({ ...event, tenantId: "other-tenant" })).resolves.toMatchObject({ status: "processed" });
        expect(writes).toHaveBeenCalledTimes(1);
      } finally { state.close(); }
    });
  });

  it("rejects a second SQLite runtime while the first owns the ledger", async () => {
    await withFile(async file => {
      const first = createSqliteAssetEventState(file);
      try {
        expect(() => createSqliteAssetEventState(file)).toThrow();
      } finally { first.close(); }
      const reopened = createSqliteAssetEventState(file);
      reopened.close();
    });
  }, 12000);

  it("rejects empty or relative state paths", () => {
    expect(() => createSqliteAssetEventState("")).toThrow("absolute");
    expect(() => createSqliteAssetEventState("relative.sqlite")).toThrow("absolute");
  });
});

