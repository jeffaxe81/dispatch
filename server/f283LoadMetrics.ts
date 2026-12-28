/**
 * F283 / #297 — pure helpers for the isolated GPS load laboratory.
 * No I/O, no connection, no production default. Measurements describe one
 * disposable lab run only; they are not a production capacity or SLA claim.
 */
export type LoadSample = {
  phase: string;
  status: number;
  elapsedMs: number;
  retries: number;
  networkError: boolean;
};

export type PhaseMetrics = {
  phase: string;
  total: number;
  accepted: number;
  conflicts: number;
  quotaDenied: number;
  otherClientErrors: number;
  serverErrors: number;
  networkErrors: number;
  retried: number;
  errorRate: number;
  throughputPerSecond: number;
  durationSeconds: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
};

/** Nearest-rank percentile over an ascending list; q in (0, 1]. */
export function percentile(ascending: number[], q: number): number {
  if (ascending.length === 0) return 0;
  if (!(q > 0 && q <= 1)) throw new Error("percentile q must be in (0, 1]");
  const rank = Math.ceil(q * ascending.length);
  return ascending[Math.min(Math.max(rank, 1), ascending.length) - 1];
}

export function summarizePhase(phase: string, samples: LoadSample[], durationSeconds: number): PhaseMetrics {
  const phaseSamples = samples.filter(sample => sample.phase === phase);
  const elapsed = phaseSamples.map(sample => sample.elapsedMs).sort((a, b) => a - b);
  const count = (predicate: (sample: LoadSample) => boolean) => phaseSamples.filter(predicate).length;
  const accepted = count(sample => sample.status === 200);
  const total = phaseSamples.length;
  const failed = count(sample => sample.status === 0 || sample.networkError || sample.status >= 400);
  const seconds = Math.max(durationSeconds, 0.001);
  return {
    phase, total, accepted,
    conflicts: count(sample => sample.status === 409),
    quotaDenied: count(sample => sample.status === 429),
    otherClientErrors: count(sample => sample.status >= 400 && sample.status < 500 && sample.status !== 409 && sample.status !== 429),
    serverErrors: count(sample => sample.status >= 500),
    networkErrors: count(sample => sample.networkError),
    retried: phaseSamples.reduce((sum, sample) => sum + Math.max(0, sample.retries), 0),
    errorRate: total === 0 ? 0 : Math.round((failed / total) * 10_000) / 10_000,
    throughputPerSecond: Math.round((accepted / seconds) * 100) / 100,
    durationSeconds: Math.round(seconds * 100) / 100,
    p50Ms: percentile(elapsed, 0.5), p95Ms: percentile(elapsed, 0.95),
    p99Ms: percentile(elapsed, 0.99), maxMs: percentile(elapsed, 1),
    meanMs: elapsed.length === 0 ? 0 : Math.round(elapsed.reduce((sum, value) => sum + value, 0) / elapsed.length),
  };
}

/** Spreads workers over the base interval (0–30% extra) to avoid lockstep bursts. */
export function pacedDelayMs(baseMs: number, workerIndex: number, workers: number): number {
  if (!(baseMs > 0) || !Number.isInteger(workerIndex) || !Number.isInteger(workers) || workers < 1) {
    throw new Error("invalid pacing parameters");
  }
  return Math.round(baseMs * (1 + ((workerIndex % workers) / Math.max(workers - 1, 1)) * 0.3));
}

export function strictlyIncreasing(values: number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (!(values[index] > values[index - 1])) return false;
  }
  return true;
}

export type SequenceInvariantInput = {
  receipts: { sequence: number; captureId: string }[];
  history: { captureId: string | null; capturedAt: Date }[];
  expectedCaptureIds: string[];
  position: { lastLocationAt: Date | null };
};

/**
 * Proves, for one durable stream, that no capture was duplicated or lost and
 * that the map watermark never regressed. Returns human-readable violations.
 */
export function validateSequenceInvariants(input: SequenceInvariantInput): string[] {
  const errors: string[] = [];
  const expected = new Set(input.expectedCaptureIds);
  const receiptIds = input.receipts.map(receipt => receipt.captureId);
  const historyIds = input.history.map(row => row.captureId ?? "");
  if (!strictlyIncreasing(input.receipts.map(receipt => receipt.sequence))) {
    errors.push("receipts are not strictly increasing by sequence");
  }
  if (new Set(receiptIds).size !== receiptIds.length) errors.push("duplicate receipt captureId");
  if (new Set(historyIds).size !== historyIds.length) errors.push("duplicate history captureId");
  if (receiptIds.length !== expected.size) errors.push(`receipts ${receiptIds.length} != acknowledged ${expected.size}`);
  if (historyIds.length !== expected.size) errors.push(`history ${historyIds.length} != acknowledged ${expected.size}`);
  for (const id of expected) {
    if (!receiptIds.includes(id)) errors.push(`receipt missing for acknowledged capture ${id}`);
    if (!historyIds.includes(id)) errors.push(`history missing for acknowledged capture ${id}`);
  }
  for (const id of [...receiptIds, ...historyIds]) {
    if (!expected.has(id)) errors.push(`unacknowledged capture persisted ${id}`);
  }
  if (input.history.length > 0) {
    const newest = input.history.reduce((max, row) => (row.capturedAt.getTime() > max.getTime() ? row.capturedAt : max), input.history[0].capturedAt);
    if (!input.position.lastLocationAt || input.position.lastLocationAt.getTime() !== newest.getTime()) {
      errors.push("map watermark does not match the newest persisted capture");
    }
  }
  return errors;
}
