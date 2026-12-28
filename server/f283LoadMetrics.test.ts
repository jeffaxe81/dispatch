import { describe, expect, it } from "vitest";
import {
  pacedDelayMs, percentile, strictlyIncreasing, summarizePhase, validateSequenceInvariants,
  type LoadSample,
} from "./f283LoadMetrics";

const sample = (status: number, elapsedMs: number, extra: Partial<LoadSample> = {}): LoadSample => ({
  phase: "sustained", status, elapsedMs, retries: 0, networkError: false, ...extra,
});

describe("F283 load metrics", () => {
  it("computes nearest-rank percentiles without extrapolation", () => {
    const values = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile(values, 1)).toBe(100);
    expect(percentile([7], 0.5)).toBe(7);
    expect(percentile([], 0.5)).toBe(0);
    expect(() => percentile([1], 0)).toThrow();
  });

  it("summarizes a phase by status class, retries and throughput", () => {
    const metrics = summarizePhase("sustained", [
      sample(200, 10), sample(200, 30), sample(200, 20), sample(200, 40),
      sample(429, 5, { retries: 1 }), sample(500, 60), sample(0, 900, { networkError: true }),
    ], 2);
    expect(metrics).toMatchObject({
      total: 7, accepted: 4, quotaDenied: 1, serverErrors: 1, networkErrors: 1, retried: 1,
      throughputPerSecond: 2, durationSeconds: 2, p50Ms: 30, p95Ms: 900, p99Ms: 900, maxMs: 900,
    });
    expect(metrics.errorRate).toBeCloseTo(3 / 7, 4);
    expect(summarizePhase("burst", [sample(200, 1)], 1).total).toBe(0);
  });

  it("paces workers with bounded jitter and rejects invalid parameters", () => {
    expect(pacedDelayMs(1000, 0, 1)).toBe(1000);
    expect(pacedDelayMs(1000, 0, 2)).toBe(1000);
    expect(pacedDelayMs(1000, 1, 2)).toBe(1300);
    for (let index = 0; index < 10; index += 1) {
      const delay = pacedDelayMs(500, index, 10);
      expect(delay).toBeGreaterThanOrEqual(500);
      expect(delay).toBeLessThanOrEqual(650);
    }
    expect(() => pacedDelayMs(0, 0, 1)).toThrow();
    expect(() => pacedDelayMs(500, 0, 0)).toThrow();
  });

  it("requires strictly increasing sequence numbers", () => {
    expect(strictlyIncreasing([1, 2, 3])).toBe(true);
    expect(strictlyIncreasing([])).toBe(true);
    expect(strictlyIncreasing([1, 1])).toBe(false);
    expect(strictlyIncreasing([3, 2])).toBe(false);
  });

  it("proves durable stream invariants and rejects duplicates, losses and watermark regression", () => {
    const t0 = new Date("2026-12-28T12:00:00.000Z");
    const t1 = new Date("2026-12-28T12:00:01.000Z");
    const base = {
      receipts: [{ sequence: 1, captureId: "a" }, { sequence: 2, captureId: "b" }],
      history: [{ captureId: "a", capturedAt: t0 }, { captureId: "b", capturedAt: t1 }],
      expectedCaptureIds: ["a", "b"],
      position: { lastLocationAt: t1 },
    };
    expect(validateSequenceInvariants(base)).toEqual([]);
    expect(validateSequenceInvariants({ ...base, receipts: [base.receipts[0], base.receipts[0]] }))
      .toEqual(expect.arrayContaining([expect.stringContaining("not strictly increasing"), expect.stringContaining("duplicate receipt")]));
    expect(validateSequenceInvariants({ ...base, history: [...base.history, { captureId: "a", capturedAt: t1 }] }))
      .toEqual(expect.arrayContaining([expect.stringContaining("duplicate history")]));
    expect(validateSequenceInvariants({ ...base, expectedCaptureIds: ["a", "b", "c"] }))
      .toEqual(expect.arrayContaining([expect.stringContaining("missing for acknowledged capture c")]));
    expect(validateSequenceInvariants({ ...base, position: { lastLocationAt: t0 } }))
      .toEqual([expect.stringContaining("watermark")]);
  });
});
