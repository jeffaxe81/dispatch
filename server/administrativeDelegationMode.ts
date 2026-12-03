/** Candidate delegation activation: opt-in only in an explicitly isolated
 * homologation runtime. A misplaced flag must not silently restore legacy
 * authorization for the two affected administrative mutations.
 */
export function delegationMode(env: {
  AXE_DELEGATION_HOMOLOGATION_ENABLED?: string;
  AXE_RUNTIME_ENV?: string;
  AXE_DEPLOYMENT_STAGE?: string;
}): "legacy" | "delegated" | "blocked" {
  const flag = env.AXE_DELEGATION_HOMOLOGATION_ENABLED;
  if (flag === undefined || flag === "" || flag === "false") return "legacy";
  if (flag === "true" && env.AXE_RUNTIME_ENV === "homologation" &&
      env.AXE_DEPLOYMENT_STAGE === "homologation") return "delegated";
  return "blocked";
}

export class AdministrativeDelegationDenied extends Error {
  constructor() {
    super("Delegação administrativa não autorizada.");
    this.name = "AdministrativeDelegationDenied";
  }
}

export function isDelegationConcurrencyError(error: unknown): boolean {
  const seen = new Set<object>();
  while (error && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    const item = error as { code?: unknown; cause?: unknown };
    if (item.code === "ER_LOCK_DEADLOCK" || item.code === "ER_LOCK_WAIT_TIMEOUT") return true;
    error = item.cause;
  }
  return false;
}
