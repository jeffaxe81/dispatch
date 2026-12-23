import { describe, expect, it, vi } from "vitest";
import { ProjectionNotAppliedError, createAssetInventoryEventConsumer } from "./assetInventoryEventConsumer";

import { createMemoryAssetEventState } from "./assetInventoryEventState";

const validEvent = {
  eventId: "asset:tenant-a:asset-1:v2:asset.updated",
  eventType: "asset.updated",
  eventVersion: "1",
  tenantId: "tenant-a",
  assetId: "asset-1",
  assetVersion: 2,
  correlationId: "corr-asset-event-0001",
  occurredAt: "2026-09-12T18:30:00.000Z",
  payload: { code: "PST-001", status: "ativo" },
};

describe("M15 AssetInventoryEventConsumer", () => {
  it("processa uma vez o mesmo evento e preserva correlação/auditoria", async () => {
    const upsertProjection = vi.fn().mockResolvedValue(undefined);
    const audit = vi.fn().mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });

    const first = await consumer.consume(validEvent);
    const replay = await consumer.consume(validEvent);

    expect(first).toEqual({ status: "processed", eventId: validEvent.eventId });
    expect(replay).toEqual({ status: "duplicate", eventId: validEvent.eventId });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(upsertProjection).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "tenant-a", assetId: "asset-1", assetVersion: 2 }));
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ eventId: validEvent.eventId, correlationId: validEvent.correlationId, result: "processed" }));
  });

  it("falha fechado para versão de envelope desconhecida sem alterar projeções", async () => {
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });

    await expect(consumer.consume({ ...validEvent, eventVersion: "999" })).rejects.toMatchObject({ code: "asset_event.unsupported_version" });
    expect(upsertProjection).not.toHaveBeenCalled();
  });

  it("ignora de forma segura tipo desconhecido e não altera estado crítico do Despacho", async () => {
    const upsertProjection = vi.fn();
    const mutateIncidentState = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn(), mutateIncidentState });

    const result = await consumer.consume({ ...validEvent, eventType: "asset.future.experimental" });

    expect(result).toEqual({ status: "ignored", eventId: validEvent.eventId });
    expect(upsertProjection).not.toHaveBeenCalled();
    expect(mutateIncidentState).not.toHaveBeenCalled();
  });

  it("isola deduplicação por tenant e eventId", async () => {
    const upsertProjection = vi.fn().mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });

    await consumer.consume(validEvent);
    await consumer.consume({ ...validEvent, tenantId: "tenant-b" });

    expect(upsertProjection).toHaveBeenCalledTimes(2);
  });
});


function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("M15 concurrent event delivery (F01)", () => {
  it("serializes simultaneous deliveries of the same tenant/event and projects only once", async () => {
    const gate = deferred<void>();
    const upsertProjection = vi.fn(() => gate.promise);
    const audit = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    const deliveries = Array.from({ length: 16 }, () => consumer.consume(validEvent));
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    gate.resolve(undefined);
    const results = await Promise.all(deliveries);
    expect(results.filter(r => r.status === "processed")).toHaveLength(1);
    expect(results.filter(r => r.status === "duplicate")).toHaveLength(15);
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([entry]) => entry.result)).toEqual(["processed", ...Array(15).fill("duplicate")]);
  });

  it("waits for the primary audit before acknowledging an overlapping duplicate", async () => {
    const entered = deferred<void>();
    const gate = deferred<void>();
    const upsertProjection = vi.fn();
    const audit = vi.fn(async entry => {
      if (entry.result === "processed") { entered.resolve(undefined); await gate.promise; }
    });
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    const first = consumer.consume(validEvent);
    await entered.promise;
    const replay = consumer.consume(validEvent);
    expect(audit).toHaveBeenCalledTimes(1);
    gate.resolve(undefined);
    await expect(first).resolves.toMatchObject({ status: "processed" });
    await expect(replay).resolves.toMatchObject({ status: "duplicate" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
  });

  it("does not serialize unrelated event or tenant keys behind a blocked projection", async () => {
    const gate = deferred<void>();
    const upsertProjection = vi.fn(projection => projection.tenantId === validEvent.tenantId && projection.eventId === validEvent.eventId ? gate.promise : undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });
    const first = consumer.consume(validEvent);
    await expect(consumer.consume({ ...validEvent, tenantId: "tenant-b" })).resolves.toMatchObject({ status: "processed" });
    await expect(consumer.consume({ ...validEvent, eventId: "fixture-other-event", assetId: "fixture-other-asset" })).resolves.toMatchObject({ status: "processed" });
    gate.resolve(undefined);
    await expect(first).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(3);
  });

  it("releases the key after a projection failure and permits a separately delivered retry", async () => {
    const gate = deferred<void>();
    const upsertProjection = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce(undefined);
    const audit = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    const initial = consumer.consume(validEvent);
    const firstFailure = expect(initial).rejects.toThrow("projection unavailable");
    const retry = consumer.consume(validEvent);
    gate.reject(new ProjectionNotAppliedError("projection unavailable"));
    await firstFailure;
    await expect(retry).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("serializes ignored deliveries until the primary ignored audit completes", async () => {
    const gate = deferred<void>();
    const event = { ...validEvent, eventType: "asset.future.experimental" };
    const audit = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    const first = consumer.consume(event);
    const retry = consumer.consume(event);
    expect(audit).toHaveBeenCalledTimes(1);
    gate.resolve(undefined);
    await expect(first).resolves.toMatchObject({ status: "ignored" });
    await expect(retry).resolves.toMatchObject({ status: "duplicate" });
    expect(upsertProjection).not.toHaveBeenCalled();
  });
});


describe("M15 audit recovery after projection (F02)", () => {
  it("repairs the original processed audit before acknowledging a retry, without reprojecting", async () => {
    const upsertProjection = vi.fn();
    const audit = vi.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(validEvent)).rejects.toThrow("audit unavailable");
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    const replayEvent = { ...validEvent, correlationId: "fixture-retry-correlation" };
    await expect(consumer.consume(replayEvent)).resolves.toEqual({ status: "processed", eventId: validEvent.eventId });
    expect(audit.mock.calls[1]?.[0]).toEqual(audit.mock.calls[0]?.[0]);
    expect(audit.mock.calls[1]?.[0]).toMatchObject({ result: "processed", correlationId: validEvent.correlationId });
    await expect(consumer.consume(replayEvent)).resolves.toMatchObject({ status: "duplicate" });
    expect(audit.mock.calls[2]?.[0]).toMatchObject({ result: "duplicate", correlationId: replayEvent.correlationId });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
  });

  it("preserves pending audit across repeated failures until an explicit delivery succeeds", async () => {
    const audit = vi.fn().mockRejectedValueOnce(new Error("audit 1")).mockRejectedValueOnce(new Error("audit 2")).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(validEvent)).rejects.toThrow("audit 1");
    await expect(consumer.consume(validEvent)).rejects.toThrow("audit 2");
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([entry]) => entry.result)).toEqual(["processed", "processed", "processed"]);
  });

  it("recovers a failed ignored audit before acknowledging duplicates", async () => {
    const event = { ...validEvent, eventType: "asset.future.experimental" };
    const upsertProjection = vi.fn();
    const audit = vi.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(event)).rejects.toThrow("audit unavailable");
    await expect(consumer.consume(event)).resolves.toMatchObject({ status: "ignored" });
    await expect(consumer.consume(event)).resolves.toMatchObject({ status: "duplicate" });
    expect(audit.mock.calls.map(([entry]) => entry.result)).toEqual(["ignored", "ignored", "duplicate"]);
    expect(upsertProjection).not.toHaveBeenCalled();
  });

  it("allows a queued delivery to recover a failed primary audit without another projection", async () => {
    const entered = deferred<void>();
    const gate = deferred<void>();
    const audit = vi.fn().mockImplementationOnce(() => { entered.resolve(undefined); return gate.promise; }).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    const first = consumer.consume(validEvent);
    const failed = expect(first).rejects.toThrow("audit failure");
    await entered.promise;
    const retry = consumer.consume(validEvent);
    const duplicate = consumer.consume(validEvent);
    gate.reject(new Error("audit failure"));
    await failed;
    await expect(retry).resolves.toMatchObject({ status: "processed" });
    await expect(duplicate).resolves.toMatchObject({ status: "duplicate" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([entry]) => entry.result)).toEqual(["processed", "processed", "duplicate"]);
  });

  it("does not reapply a completed projection or primary audit after failure to audit a duplicate", async () => {
    const audit = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("duplicate audit unavailable")).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    await expect(consumer.consume(validEvent)).rejects.toThrow("duplicate audit unavailable");
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "duplicate" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([entry]) => entry.result)).toEqual(["processed", "duplicate", "duplicate"]);
  });

  it("preserves independent audit state for identical event IDs in different tenants", async () => {
    const audit = vi.fn().mockRejectedValueOnce(new Error("tenant-a audit unavailable")).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(validEvent)).rejects.toThrow("tenant-a audit unavailable");
    await expect(consumer.consume({ ...validEvent, tenantId: "tenant-b" })).resolves.toMatchObject({ status: "processed" });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls.map(([entry]) => [entry.tenantId, entry.result])).toEqual([
      ["tenant-a", "processed"], ["tenant-b", "processed"], ["tenant-a", "processed"],
    ]);
  });
});


describe("M15 event ordering and validation (F03–F05)", () => {
  it("ignores an earlier or equal version after applying a newer one", async () => {
    const writes: number[] = [];
    const audit = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection: p => { writes.push(p.assetVersion); }, audit });
    await consumer.consume({ ...validEvent, eventId: "new-v3", assetVersion: 3 });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "ignored", reason: "stale_version" });
    await expect(consumer.consume({ ...validEvent, eventId: "same-v3", assetVersion: 3 })).resolves.toMatchObject({ status: "ignored", reason: "stale_version" });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "duplicate" });
    expect(writes).toEqual([3]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: "ignored", reason: "stale_version" }));
  });

  it("serializes same-asset versions and ignores the older delivery after the newer projection settles", async () => {
    const gate = deferred<void>();
    const writes: number[] = [];
    const consumer = createAssetInventoryEventConsumer({ upsertProjection: async p => { writes.push(p.assetVersion); if (p.assetVersion === 3) await gate.promise; }, audit: vi.fn() });
    const newest = consumer.consume({ ...validEvent, eventId: "new-v3", assetVersion: 3 });
    const old = consumer.consume(validEvent);
    await Promise.resolve();
    expect(writes).toEqual([3]);
    gate.resolve(undefined);
    await expect(newest).resolves.toMatchObject({ status: "processed" });
    await expect(old).resolves.toMatchObject({ status: "ignored", reason: "stale_version" });
    expect(writes).toEqual([3]);
  });

  it("does not regress a watermark while the primary audit awaits retry", async () => {
    const writes: number[] = [];
    const audit = vi.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection: p => { writes.push(p.assetVersion); }, audit });
    const newer = { ...validEvent, eventId: "new-v3", assetVersion: 3 };
    await expect(consumer.consume(newer)).rejects.toThrow("audit unavailable");
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "ignored", reason: "stale_version" });
    await expect(consumer.consume(newer)).resolves.toMatchObject({ status: "processed" });
    expect(writes).toEqual([3]);
  });

  it("does not advance a watermark if the higher projection failed", async () => {
    const upsertProjection = vi.fn().mockRejectedValueOnce(new ProjectionNotAppliedError("failed before commit")).mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });
    await expect(consumer.consume({ ...validEvent, eventId: "new-v3", assetVersion: 3 })).rejects.toThrow("failed before commit");
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(2);
  });

  it.each([
    null, [], { ...validEvent, tenantId: 123 }, { ...validEvent, eventId: " " },
    { ...validEvent, assetVersion: 0 }, { ...validEvent, assetVersion: 1.5 },
    { ...validEvent, assetVersion: 2147483648 }, { ...validEvent, occurredAt: "not-date" },
    { ...validEvent, occurredAt: "2026-02-30T00:00:00Z" }, { ...validEvent, payload: [] },
    { ...validEvent, payload: { n: Infinity } }, { ...validEvent, payload: { assetId: "other" } },
    { ...validEvent, payload: { version: 99 } }, { ...validEvent, extra: "unexpected" },
    { ...validEvent, correlationId: "x" }, { ...validEvent, eventId: "x\u0000y" },
  ])("rejects invalid input %# before projection or audit", async input => {
    const upsertProjection = vi.fn();
    const audit = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(input)).rejects.toMatchObject({ code: "asset_event.invalid" });
    expect(upsertProjection).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("accepts actual Motor-style payload and JSON key reordering with a new delivery correlation", async () => {
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });
    const payload = { assetId: validEvent.assetId, version: 2, technicalData: { b: [1, 2], a: "x" } };
    await expect(consumer.consume({ ...validEvent, payload })).resolves.toMatchObject({ status: "processed" });
    await expect(consumer.consume({ ...validEvent, correlationId: "fixture-new-correlation", payload: { technicalData: { a: "x", b: [1, 2] }, version: 2, assetId: validEvent.assetId } })).resolves.toMatchObject({ status: "duplicate" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
  });

  it.each([
    { assetId: "other" }, { assetVersion: 3 }, { eventType: "asset.created" },
    { occurredAt: "2026-09-12T18:31:00.000Z" }, { payload: { code: "changed" } },
  ])("rejects conflicting reuse of event identity %#", async mutation => {
    const upsertProjection = vi.fn();
    const audit = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await consumer.consume(validEvent);
    await expect(consumer.consume({ ...validEvent, ...mutation })).rejects.toMatchObject({ code: "asset_event.conflict" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: "rejected" }));
  });

  it("does not hijack a pending original audit with conflicting content", async () => {
    const audit = vi.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockResolvedValue(undefined);
    const upsertProjection = vi.fn();
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit });
    await expect(consumer.consume(validEvent)).rejects.toThrow("audit unavailable");
    await expect(consumer.consume({ ...validEvent, assetId: "other" })).rejects.toMatchObject({ code: "asset_event.conflict" });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    expect(audit.mock.calls[2]?.[0]).toMatchObject({ assetId: validEvent.assetId, result: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(1);
  });

  it("retains the original identity binding after a projection failure", async () => {
    const upsertProjection = vi.fn().mockRejectedValueOnce(new ProjectionNotAppliedError("projection unavailable")).mockResolvedValue(undefined);
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });
    await expect(consumer.consume(validEvent)).rejects.toThrow("projection unavailable");
    await expect(consumer.consume({ ...validEvent, assetVersion: 3 })).rejects.toMatchObject({ code: "asset_event.conflict" });
    await expect(consumer.consume(validEvent)).resolves.toMatchObject({ status: "processed" });
    expect(upsertProjection).toHaveBeenCalledTimes(2);
  });
});


describe("F08 ambiguous projection acknowledgement", () => {
  it("never calls an external projection again after a commit with lost acknowledgement", async () => {
    const effects: string[] = [];
    const upsertProjection = vi.fn(async (p: { eventId: string }) => {
      effects.push(p.eventId);
      throw new Error("connection lost after commit");
    });
    const consumer = createAssetInventoryEventConsumer({ upsertProjection, audit: vi.fn() });
    await expect(consumer.consume(validEvent)).rejects.toMatchObject({ code: "asset_event.reconciliation_required" });
    await expect(consumer.consume(validEvent)).rejects.toMatchObject({ code: "asset_event.reconciliation_required" });
    await expect(consumer.consume({ ...validEvent, eventId: "newer", assetVersion: 3 })).rejects.toMatchObject({ code: "asset_event.reconciliation_required" });
    expect(effects).toEqual([validEvent.eventId]);
    expect(upsertProjection).toHaveBeenCalledTimes(1);
  });
});

describe("F07 shared state consumers", () => {
  it("serializes primary audit across consumers sharing one state object", async () => {
    const state = createMemoryAssetEventState();
    const gate = deferred<void>();
    const entered = deferred<void>();
    const projection = vi.fn();
    const audit = vi.fn().mockImplementationOnce(async () => { entered.resolve(); await gate.promise; });
    const first = createAssetInventoryEventConsumer({ state, upsertProjection: projection, audit });
    const second = createAssetInventoryEventConsumer({ state, upsertProjection: projection, audit });
    const initial = first.consume(validEvent);
    await entered.promise;
    const replay = second.consume(validEvent);
    await Promise.resolve();
    expect(audit).toHaveBeenCalledTimes(1);
    gate.resolve();
    await expect(initial).resolves.toMatchObject({ status: "processed" });
    await expect(replay).resolves.toMatchObject({ status: "duplicate" });
    expect(projection).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([e]) => e.result)).toEqual(["processed", "duplicate"]);
  });
});
