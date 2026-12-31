/**
 * R010 — Auditoria estruturada e sanitizada de concessões e revogações RBAC.
 *
 * Garante registro explícito de ator, alvo, papel (ID e código), organização/
 * unidade/equipe, expiração e revogação sem incluir credenciais ou segredos.
 */
export type RbacGrantAuditInput = {
  actorUserId: number;
  targetUserId: number;
  roleId: number;
  roleCode: string;
  organizationId?: number | null;
  organizationalUnitId?: number | null;
  teamId?: number | null;
  expiresAt?: Date | null;
  replacedAssignmentIds?: number[];
  replacedRoleIds?: number[];
  sessionsRevokedAt: Date;
};

export type RbacRevocationAuditInput = {
  actorUserId: number;
  targetUserId: number;
  assignmentId: number;
  roleId: number;
  roleCode: string;
  organizationId?: number | null;
  organizationalUnitId?: number | null;
  teamId?: number | null;
  expiresAt?: Date | null;
  previousActive: boolean;
  nextActive: boolean;
  replacedAssignmentIds?: number[];
  sessionsRevokedAt: Date;
};

function sanitizeCode(value: string): string {
  return value.trim().slice(0, 120);
}

export function buildRbacGrantAuditPayload(input: RbacGrantAuditInput) {
  return {
    beforeData: {
      replacedAssignmentIds: [...(input.replacedAssignmentIds ?? [])],
      replacedRoleIds: [...(input.replacedRoleIds ?? [])],
    },
    afterData: {
      actorUserId: input.actorUserId,
      userId: input.targetUserId,
      targetUserId: input.targetUserId,
      roleId: input.roleId,
      roleCode: sanitizeCode(input.roleCode),
      organizationId: input.organizationId ?? null,
      organizationalUnitId: input.organizationalUnitId ?? null,
      teamId: input.teamId ?? null,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      sessionsRevoked: true,
      sessionsRevokedAt: input.sessionsRevokedAt.toISOString(),
      singleActiveProfile: true,
    },
  };
}

export function buildRbacRevocationAuditPayload(input: RbacRevocationAuditInput) {
  const revokedAt = input.nextActive ? null : input.sessionsRevokedAt.toISOString();
  return {
    beforeData: {
      active: input.previousActive,
      userId: input.targetUserId,
      roleId: input.roleId,
      roleCode: sanitizeCode(input.roleCode),
      organizationId: input.organizationId ?? null,
      organizationalUnitId: input.organizationalUnitId ?? null,
      teamId: input.teamId ?? null,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      replacedAssignmentIds: [...(input.replacedAssignmentIds ?? [])],
    },
    afterData: {
      actorUserId: input.actorUserId,
      assignmentId: input.assignmentId,
      userId: input.targetUserId,
      targetUserId: input.targetUserId,
      roleId: input.roleId,
      roleCode: sanitizeCode(input.roleCode),
      organizationId: input.organizationId ?? null,
      organizationalUnitId: input.organizationalUnitId ?? null,
      teamId: input.teamId ?? null,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      active: input.nextActive,
      revokedAt,
      sessionsRevoked: true,
      sessionsRevokedAt: input.sessionsRevokedAt.toISOString(),
      singleActiveProfile: true,
    },
  };
}
