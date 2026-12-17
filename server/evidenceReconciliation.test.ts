import { describe, expect, it } from "vitest";
import {
  EVIDENCE_RESERVATION_STALE_MINUTES,
  evidenceRecoveryReason,
  classifyEvidenceIntegrity,
} from "./evidenceReconciliation";

const now = new Date("2026-11-06T12:00:00.000Z");

describe("safe evidence recovery candidate triage", () => {
  it("always flags explicit cleanup-required attempts for manual review", () => {
    expect(evidenceRecoveryReason({
      state: "cleanup_required", updatedAt: now,
      hasEvidenceReference: true, now,
    })).toBe("cleanup_pending_review");
  });

  it("flags only stale reserved attempts; recent transfers must not be disrupted", () => {
    const withinWindow = new Date(now.getTime() - (EVIDENCE_RESERVATION_STALE_MINUTES - 1) * 60_000);
    const stale = new Date(now.getTime() - (EVIDENCE_RESERVATION_STALE_MINUTES + 1) * 60_000);
    expect(evidenceRecoveryReason({
      state: "reserved", updatedAt: withinWindow, hasEvidenceReference: false, now,
    })).toBeNull();
    expect(evidenceRecoveryReason({
      state: "reserved", updatedAt: stale, hasEvidenceReference: false, now,
    })).toBe("stale_upload_reservation");
  });

  it("flags committed uploads that have lost the underlying evidence reference", () => {
    expect(evidenceRecoveryReason({
      state: "committed", updatedAt: now, hasEvidenceReference: false, now,
    })).toBe("missing_evidence_reference");
    expect(evidenceRecoveryReason({
      state: "committed", updatedAt: now, hasEvidenceReference: true, now,
    })).toBeNull();
  });
});

describe("evidence integrity metadata reconciliation",()=>{
  const ref={id:12,incidentId:7,fileName:"test.pdf",contentType:"application/pdf",byteSize:42};
  const event={evidenceId:12,fileName:ref.fileName,contentType:ref.contentType,byteSize:42};
  const audit={...event,incidentId:7,storagePersisted:true};
  const digest="a".repeat(64);
  it("identifies consistent historical digest but does not verify a remote object",()=>{
    expect(classifyEvidenceIntegrity(ref,[{...audit,contentSha256:digest}],[{...event,contentSha256:digest}]))
      .toEqual({reason:"matching_historical_digest",digest});
  });
  it("does not create confidence for legacy evidence without both digests",()=>{
    expect(classifyEvidenceIntegrity(ref,[audit],[event])).toEqual({reason:"legacy_digest_unavailable",digest:null});
    expect(classifyEvidenceIntegrity(ref,[audit],[{...event,contentSha256:digest}]).reason).toBe("inconsistent_history");
  });
  it("rejects duplicate, absent, conflicting and wrong-incident history",()=>{
    expect(classifyEvidenceIntegrity(ref,[audit,audit],[event]).reason).toBe("ambiguous_history");
    expect(classifyEvidenceIntegrity(ref,[],[event]).reason).toBe("missing_history");
    expect(classifyEvidenceIntegrity(ref,[{...audit,incidentId:8,contentSha256:digest}],[{...event,contentSha256:digest}]).reason).toBe("inconsistent_history");
    expect(classifyEvidenceIntegrity(ref,[{...audit,contentSha256:digest}],[{...event,contentSha256:"b".repeat(64)}]).digest).toBeNull();
  });
});
