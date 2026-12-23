export function canUpdateRoleDefinition(input: { isSystem: boolean; permissionIdsProvided: boolean; defaultScopeProvided?: boolean; active?: boolean }) {
  if (!input.isSystem) return true;
  if (input.permissionIdsProvided || input.defaultScopeProvided) return false;
  if (input.active !== undefined) return false;
  return true;
}

export type RoleScopeAssignment = {
  defaultScope: "global" | "organizacao" | "unidade" | "departamento" | "grupo" | "equipe";
  organizationId?: number | null;
  organizationalUnitId?: number | null;
  teamId?: number | null;
};

/**
 * A global grant is valid only if ALL subordinate identifiers are absent.
 * Malformed records must never be promoted to unrestricted access merely
 * because their defaultScope says "global".
 */
export function isCanonicalGlobalScope(input: RoleScopeAssignment): boolean {
  return input.defaultScope === "global" &&
    input.organizationId == null &&
    input.organizationalUnitId == null &&
    input.teamId == null;
}

/**
 * Retain non-global grants and only canonical global grants. The effective
 * access snapshot keeps the original assignments to prevent legacy fallback,
 * but must not issue permissions through a malformed global assignment.
 */
export function filterCanonicalGlobalPermissions<T extends RoleScopeAssignment>(
  rows: readonly T[],
): T[] {
  return rows.filter(row => row.defaultScope !== "global" || isCanonicalGlobalScope(row));
}

function isScopeId(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isRoleScopeAssignmentValid(input: RoleScopeAssignment) {
  if (input.defaultScope === "global") return isCanonicalGlobalScope(input);
  // Preserve valid composite organization/unit/team grants, including PWA
  // and QA team grants. Every supplied identifier must be canonical.
  for (const id of [input.organizationId, input.organizationalUnitId, input.teamId]) {
    if (id != null && !isScopeId(id)) return false;
  }
  if (input.defaultScope === "organizacao") return isScopeId(input.organizationId);
  if (["unidade", "departamento", "grupo"].includes(input.defaultScope))
    return isScopeId(input.organizationId) && isScopeId(input.organizationalUnitId);
  return input.defaultScope === "equipe" && isScopeId(input.teamId);
}

/** Validate relationships from freshly read rows before a grant is written.
 * Missing optional IDs are not inferred into additional permissions.
 */
export function assertRoleScopeRelationships(input: RoleScopeAssignment, rows: {
  unit?: { organizationId: number } | null;
  team?: { organizationId: number | null; organizationalUnitId: number | null } | null;
}) {
  if (!isRoleScopeAssignmentValid(input))
    throw new Error("O escopo informado não atende ao nível exigido pelo perfil.");
  if (input.organizationalUnitId != null && (!rows.unit ||
      (input.organizationId != null && rows.unit.organizationId !== input.organizationId)))
    throw new Error("A unidade do perfil pertence a outra organização ou não existe.");
  if (input.teamId != null && (!rows.team ||
      (input.organizationId != null && rows.team.organizationId !== input.organizationId) ||
      (input.organizationalUnitId != null && rows.team.organizationalUnitId !== input.organizationalUnitId) ||
      (rows.unit && rows.team.organizationId !== rows.unit.organizationId)))
    throw new Error("A equipe do perfil possui vínculo organizacional incompatível.");
}
