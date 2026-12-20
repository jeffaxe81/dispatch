export const REQUIRED_REAL_GATES = ["DISPATCH-REAL-01", "DISPATCH-REAL-02", "DISPATCH-REAL-03"] as const;

type GateId = (typeof REQUIRED_REAL_GATES)[number];
export type ReadinessResult = {
  decision: "NO_GO" | "MANUAL_GO_REVIEW_REQUIRED";
  production_approved: false;
  ci_not_assessed: true;
  manifest_valid: boolean;
  required_gates: 3;
  evidenced_gates: number;
  /** Percentual somente dos três gates reais, nunca percentual global do produto. */
  real_environment_progress_percent: number;
  pending_gate_ids: string[];
  findings: string[];
};
const allowed = new Set(["PENDING_REAL_ENVIRONMENT", "PASSED_REAL_ENVIRONMENT", "FAILED_REAL_ENVIRONMENT"]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isValidReviewDate(v: unknown, now: Date): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00.000Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v &&
    v <= now.toISOString().slice(0, 10);
}
function isUtcTimestamp(v: unknown, now: Date): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v)) return false;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime()) || d.getTime() > now.getTime()) return false;
  return d.toISOString() === (v.includes(".") ? v : v.replace("Z", ".000Z"));
}
function isReviewedEvidenceTimestamp(v: unknown, reviewDate: unknown, now: Date): boolean {
  return isUtcTimestamp(v, now) && typeof v === "string" &&
    typeof reviewDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(reviewDate) &&
    v.slice(0, 10) <= reviewDate;
}
function meaningful(v: unknown): boolean {
  return typeof v === "string" && !!v.trim() &&
    !new Set(["tbd", "unknown", "unassigned", "pending", "n/a", "none", "-"]).has(v.trim().toLowerCase());
}
function approvedOwner(v: unknown): boolean {
  return meaningful(v) && typeof v === "string" && v.trim().toLowerCase() !== "to_be_assigned";
}
function componentVersionsOK(v: unknown): v is Record<string, string> {
  return isRecord(v) && Object.entries(v).length > 0 &&
    Object.entries(v).every(([name, version]) => meaningful(name) && meaningful(version));
}
function isSafeEvidenceUrl(v: unknown): boolean {
  if (typeof v !== "string") return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/**
 * Evaluates already recorded evidence only. Never changes runtime state,
 * reads secrets, contacts other services, or approves production.
 */
export function evaluateDispatchReadiness(manifest: unknown, now = new Date()): ReadinessResult {
  const findings: string[] = [];
  const pending: string[] = [];
  let evidenced = 0;
  const versionSets = new Set<string>();
  const evaluatedCodeShas = new Set<string>();

  if (!isRecord(manifest) || manifest.schema_version !== 1 ||
      manifest.project !== "AXE Dispatch" ||
      !isValidReviewDate(manifest.review_date, now) ||
      manifest.release_status !== "NOT_APPROVED_FOR_PRODUCTION") {
    findings.push("INVALID_RELEASE_MANIFEST");
  }
  const policy = isRecord(manifest) && isRecord(manifest.policy) ? manifest.policy : {};
  if (policy.manual_environment_tests_required_before_production_go !== true ||
      policy.do_not_claim_unperformed_tests_as_passed !== true ||
      policy.do_not_disable_technical_security_gates !== true) {
    findings.push("POLICY_UNSAFE");
  }

  const list = isRecord(manifest) ? manifest.external_environment_tests : undefined;
  if (!Array.isArray(list)) findings.push("REQUIRED_GATES_UNAVAILABLE");
  const gates = new Map<GateId, Record<string, unknown>>();
  for (const row of Array.isArray(list) ? list : []) {
    if (!isRecord(row) || !REQUIRED_REAL_GATES.includes(row.id as GateId)) {
      findings.push("UNKNOWN_GATE");
      continue;
    }
    const id = row.id as GateId;
    if (gates.has(id)) findings.push("DUPLICATE_GATE");
    else gates.set(id, row);
  }
  for (const id of REQUIRED_REAL_GATES) {
    const gate = gates.get(id);
    if (!gate) {
      pending.push(id);
      findings.push("MISSING_GATE");
      continue;
    }
    if (gate.gate !== "PRODUCTION_GO" || !allowed.has(gate.status as string) ||
        !meaningful(gate.procedure) || !meaningful(gate.evidence_required)) {
      pending.push(id);
      findings.push("INVALID_GATE");
      continue;
    }
    if (gate.status !== "PASSED_REAL_ENVIRONMENT") {
      pending.push(id);
      if (gate.status === "FAILED_REAL_ENVIRONMENT") findings.push("FAILED_REAL_TEST");
      continue;
    }
    if (!approvedOwner(gate.owner) || typeof gate.code_sha !== "string" ||
        !/^[0-9a-f]{40}$/i.test(gate.code_sha) ||
        !componentVersionsOK(gate.component_versions) ||
        !isReviewedEvidenceTimestamp(gate.executed_at, isRecord(manifest) ? manifest.review_date : null, now) ||
        !isSafeEvidenceUrl(gate.evidence_url)) {
      pending.push(id);
      findings.push("INCOMPLETE_EVIDENCE");
      continue;
    }
    evidenced++;
    evaluatedCodeShas.add(gate.code_sha as string);
    const versions = gate.component_versions as Record<string, string>;
    versionSets.add(JSON.stringify(Object.entries(versions).sort(([a], [b]) => a.localeCompare(b))));
  }
  if (evaluatedCodeShas.size > 1) findings.push("INCONSISTENT_EVIDENCE_SET");
  if (versionSets.size > 1) findings.push("INCONSISTENT_COMPONENT_VERSIONS");
  const structureErrors = ["INVALID_RELEASE_MANIFEST", "POLICY_UNSAFE", "REQUIRED_GATES_UNAVAILABLE", "UNKNOWN_GATE", "DUPLICATE_GATE", "MISSING_GATE", "INVALID_GATE"];
  const manifestValid = !findings.some(f => structureErrors.includes(f));
  // An invalid manifest cannot establish completion of any required gate.
  const verified = manifestValid ? evidenced : 0;
  return {
    decision: manifestValid && pending.length === 0 && evaluatedCodeShas.size <= 1 &&
      versionSets.size <= 1 ? "MANUAL_GO_REVIEW_REQUIRED" : "NO_GO",
    production_approved: false,
    ci_not_assessed: true,
    manifest_valid: manifestValid,
    required_gates: 3,
    evidenced_gates: verified,
    real_environment_progress_percent: Math.floor((verified * 100) / REQUIRED_REAL_GATES.length),
    pending_gate_ids: manifestValid ? pending : [...REQUIRED_REAL_GATES],
    findings: [...new Set(findings)],
  };
}


/** Markdown sanitizado para GitHub Actions; só usa contadores e IDs fixos. */
export function formatDispatchReadinessSummary(result: ReadinessResult): string {
  const pending = new Set(result.pending_gate_ids);
  const evidenced = result.manifest_valid ? result.evidenced_gates : 0;
  const progress = result.manifest_valid ? result.real_environment_progress_percent : 0;
  const incompatible = result.findings.includes("INCONSISTENT_EVIDENCE_SET") ||
    result.findings.includes("INCONSISTENT_COMPONENT_VERSIONS");
  const decision = result.manifest_valid && !incompatible ? result.decision : "NO_GO";
  const statuses = REQUIRED_REAL_GATES.map(id =>
    "| " + id + " | " + (!result.manifest_valid ? "Não validado (manifesto inválido)" :
      pending.has(id) ? "Pendente" : incompatible ? "Evidência individual; conjunto incompatível" :
      "Evidência registrada para revisão") + " |"
  );
  return [
    "### AXE Dispatch — liberação operacional",
    "",
    "**Status operacional: " + decision + "**",
    "",
    "- Homologação real: **" + progress + "% (" + evidenced + "/3 gates)**",
    "- Autorização de produção: **NÃO**",
    "- CI técnica: **verificada em etapa independente**",
    "",
    "| Gate | Evidência documental |",
    "| --- | --- |",
    ...statuses,
    "",
    ...(result.manifest_valid && incompatible ? [
      "**Conjunto de evidências incompatível:** os registros individuais não comprovam um único candidato com as mesmas versões. Reconciliar os SHAs e componentes antes da revisão de GO.",
      "",
    ] : []),
    "Aprovação técnica da CI não substitui homologação real e decisão humana de GO/NO-GO.",
    "",
  ].join("\n");
}
