/**
 * Read-only triage of durable evidence upload reservations.
 * Never infer that an external blob can be deleted based on the ledger alone.
 */
export type EvidenceRecoveryState = "reserved" | "committed" | "cleanup_required";
export type EvidenceRecoveryReason =
  | "cleanup_pending_review"
  | "stale_upload_reservation"
  | "missing_evidence_reference";

export const EVIDENCE_RESERVATION_STALE_MINUTES = 15;

export function evidenceRecoveryReason(input: {
  state: EvidenceRecoveryState;
  updatedAt: Date;
  hasEvidenceReference: boolean;
  now: Date;
}): EvidenceRecoveryReason | null {
  if (input.state === "cleanup_required") return "cleanup_pending_review";
  if (input.state === "reserved") {
    const cutoff = input.now.getTime() - EVIDENCE_RESERVATION_STALE_MINUTES * 60_000;
    return input.updatedAt.getTime() < cutoff ? "stale_upload_reservation" : null;
  }
  return !input.hasEvidenceReference ? "missing_evidence_reference" : null;
}

/** Metadata provenance only; a matching digest is NOT proof that the current
 * external bytes still exist or match. Downloads verify them independently. */
export type EvidenceIntegrityReference = {
  id:number; incidentId:number; fileName:string; contentType:string; byteSize:number;
};
export type EvidenceIntegrityReason =
  | "matching_historical_digest" | "legacy_digest_unavailable" |
    "missing_history" | "ambiguous_history" | "inconsistent_history";

export function classifyEvidenceIntegrity(
  ref: EvidenceIntegrityReference,
  audit: Array<Record<string,unknown> | null>,
  events: Array<Record<string,unknown> | null>,
): {reason:EvidenceIntegrityReason; digest:string|null} {
  const result=(reason:EvidenceIntegrityReason,digest:string|null=null)=>({reason,digest});
  if(audit.length>1 || events.length>1) return result("ambiguous_history");
  if(audit.length!==1 || events.length!==1) return result("missing_history");
  const a=audit[0], e=events[0];
  const matches=(v:Record<string,unknown>|null)=>v?.evidenceId===ref.id &&
    v.fileName===ref.fileName && v.contentType===ref.contentType && v.byteSize===ref.byteSize;
  if(!matches(a)||!matches(e)||a?.incidentId!==ref.incidentId||a.storagePersisted!==true)
    return result("inconsistent_history");
  if(!Object.prototype.hasOwnProperty.call(a,"contentSha256")&&!Object.prototype.hasOwnProperty.call(e,"contentSha256"))
    return result("legacy_digest_unavailable");
  if(typeof a.contentSha256!=="string"||!/^[a-f0-9]{64}$/.test(a.contentSha256)||
    a.contentSha256!==e?.contentSha256) return result("inconsistent_history");
  return result("matching_historical_digest",a.contentSha256);
}
