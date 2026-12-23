/** Candidate transition policy: ordinary accounts that have entered managed
 * RBAC must not regain legacy privileges just because their final grant ended.
 * Base administrators and the configured owner retain the existing recovery
 * path; QA and expiry gates remain independent and unchanged.
 */
export function requiresManagedProfile(input: {
  hasAssignmentHistory: boolean;
  role: "user" | "admin";
  openId: string;
  ownerOpenId: string;
}): boolean {
  return input.hasAssignmentHistory && input.role !== "admin" &&
    !(input.ownerOpenId !== "" && input.openId === input.ownerOpenId);
}

export function managedProfileUnavailable(input: Parameters<typeof requiresManagedProfile>[0] & {
  validAssignmentCount: number;
}): boolean {
  return requiresManagedProfile(input) && input.validAssignmentCount === 0;
}
