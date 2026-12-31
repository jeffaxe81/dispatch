/**
 * R005 — Matriz canônica de menor privilégio por recurso.
 *
 * Mapeia os códigos de permissão concedidos pelo sistema aos seus recursos,
 * ações, escopo mínimo esperado e endpoints documentados (tRPC / REST v1),
 * garantindo que nenhuma permissão operacional ou de homologação exista sem
 * cobertura rastreável.
 */
export type LeastPrivilegeScope = "equipe" | "unidade" | "organizacao" | "global";

export type LeastPrivilegeEntry = {
  code: string;
  resource: string;
  action: string;
  minScope: LeastPrivilegeScope;
  readOnly: boolean;
  endpoints: readonly string[];
  summary: string;
};

export const LEAST_PRIVILEGE_MATRIX: readonly LeastPrivilegeEntry[] = [
  {
    code: "occurrences.view",
    resource: "occurrences",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: [
      "dashboard.summary",
      "incidents.list",
      "incidents.listSnapshot",
      "incidents.get",
      "incidents.timeline",
      "incidents.evidence.list",
      "gis.route",
      "gis.rankCandidates",
      "GET /api/v1/incidents",
      "GET /api/v1/incidents/:incidentId",
      "GET /api/v1/field/assignments",
    ],
    summary: "Consultar ocorrências, histórico, anexos e rotas dentro do escopo autorizado.",
  },
  {
    code: "occurrences.create",
    resource: "occurrences",
    action: "create",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.create"],
    summary: "Registrar nova ocorrência no tenant autorizado.",
  },
  {
    code: "occurrences.edit",
    resource: "occurrences",
    action: "edit",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.update"],
    summary: "Editar dados cadastrais da ocorrência dentro do tenant.",
  },
  {
    code: "occurrences.assign",
    resource: "occurrences",
    action: "assign",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.assign"],
    summary: "Vincular ocorrência a equipe elegível no tenant.",
  },
  {
    code: "occurrences.change_priority",
    resource: "occurrences",
    action: "change_priority",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.update"],
    summary: "Alterar prioridade operacional de ocorrência autorizada.",
  },
  {
    code: "occurrences.transition",
    resource: "occurrences",
    action: "transition",
    minScope: "equipe",
    readOnly: false,
    endpoints: [
      "incidents.transition",
      "incidents.transitionDurable",
      "incidents.respondToAssignment",
      "incidents.changeOwnership",
      "teams.recordLocation",
    ],
    summary: "Executar transições de ciclo de vida, posse e envio GPS da equipe vinculada.",
  },
  {
    code: "occurrences.close",
    resource: "occurrences",
    action: "close",
    minScope: "equipe",
    readOnly: false,
    endpoints: ["incidents.transition"],
    summary: "Encerrar ocorrência atendida mediante gate de fechamento.",
  },
  {
    code: "dispatch.view",
    resource: "dispatch",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["incidents.list", "teams.list"],
    summary: "Visualizar fila e estado de despachos no escopo autorizado.",
  },
  {
    code: "dispatch.create",
    resource: "dispatch",
    action: "create",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.assign"],
    summary: "Despachar equipe e viatura coerentes com o tenant da ocorrência.",
  },
  {
    code: "dispatch.reassign",
    resource: "dispatch",
    action: "reassign",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.assign", "incidents.changeOwnership"],
    summary: "Redistribuir despacho ou posse operacional entre equipes/agentes do mesmo tenant.",
  },
  {
    code: "dispatch.cancel",
    resource: "dispatch",
    action: "cancel",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["incidents.transition"],
    summary: "Cancelar despacho ou ocorrência com justificativa auditada.",
  },
  {
    code: "agents.view",
    resource: "agents",
    action: "view",
    minScope: "organizacao",
    readOnly: true,
    endpoints: ["teams.list"],
    summary: "Consultar agentes vinculados às equipes autorizadas.",
  },
  {
    code: "agents.track",
    resource: "agents",
    action: "track",
    minScope: "organizacao",
    readOnly: true,
    endpoints: ["teams.list", "gis.rankCandidates"],
    summary: "Acompanhar telemetria operacional de agentes no tenant.",
  },
  {
    code: "teams.view",
    resource: "teams",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["teams.list", "gis.rankCandidates"],
    summary: "Listar equipes ativas no escopo autorizado.",
  },
  {
    code: "teams.manage",
    resource: "teams",
    action: "manage",
    minScope: "equipe",
    readOnly: false,
    endpoints: ["teams.create", "teams.updateStatus", "teams.updateShift"],
    summary: "Gerenciar cadastro, status operacional e turno de equipes no tenant.",
  },
  {
    code: "vehicles.view",
    resource: "vehicles",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["vehicles.list"],
    summary: "Listar viaturas mapeadas no tenant autorizado.",
  },
  {
    code: "vehicles.manage",
    resource: "vehicles",
    action: "manage",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["vehicles.create", "vehicles.updateStatus"],
    summary: "Cadastrar e alterar disponibilidade de viaturas mapeadas no tenant.",
  },
  {
    code: "audit.view",
    resource: "audit",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["audit.operations", "incidents.audit"],
    summary: "Consultar trilha de auditoria restrita ao escopo autorizado.",
  },
  {
    code: "reports.view",
    resource: "reports",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["reports.overview", "reports.savedFilters.save", "GET /api/v1/openapi.json"],
    summary: "Consultar relatórios operacionais e filtros salvos no tenant.",
  },
  {
    code: "reports.export",
    resource: "reports",
    action: "export",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["reports.export", "incidents.export"],
    summary: "Exportar relatórios e ocorrências filtrados pelo tenant e equipe autorizados.",
  },
  {
    code: "workflow_tasks.view",
    resource: "workflow_tasks",
    action: "view",
    minScope: "organizacao",
    readOnly: true,
    endpoints: ["workflowSlaOperational.list", "workflowSlaOperational.snapshot"],
    summary: "Consultar alertas e snapshot operacional de SLA no tenant.",
  },
  {
    code: "work_shifts.view",
    resource: "work_shifts",
    action: "view",
    minScope: "equipe",
    readOnly: true,
    endpoints: ["workShifts.current"],
    summary: "Consultar escalas e passagens de plantão no escopo autorizado.",
  },
  {
    code: "work_shifts.control",
    resource: "work_shifts",
    action: "control",
    minScope: "equipe",
    readOnly: false,
    endpoints: ["workShifts.confirmHandoff"],
    summary: "Registrar passagem de plantão operacional no escopo autorizado.",
  },
  {
    code: "roles.create",
    resource: "roles",
    action: "create",
    minScope: "global",
    readOnly: false,
    endpoints: ["access.createRole", "access.createPermission"],
    summary: "Criar papéis e permissões locais fora do namespace reservado homolog_.",
  },
  {
    code: "roles.edit",
    resource: "roles",
    action: "edit",
    minScope: "global",
    readOnly: false,
    endpoints: ["access.updateRole"],
    summary: "Atualizar papéis customizados com revogação transacional de sessões.",
  },
  {
    code: "roles.assign",
    resource: "roles",
    action: "assign",
    minScope: "organizacao",
    readOnly: false,
    endpoints: ["access.assignUserRole", "access.setUserRoleAssignmentActive"],
    summary: "Atribuir, reativar ou revogar vínculos de perfil com auditoria completa.",
  },
  {
    code: "users.edit",
    resource: "users",
    action: "edit",
    minScope: "global",
    readOnly: false,
    endpoints: ["users.updateProfileAccess"],
    summary: "Gerenciar dados operacionais e perfil de acesso de usuários.",
  },
  {
    code: "users.disable",
    resource: "users",
    action: "disable",
    minScope: "global",
    readOnly: false,
    endpoints: ["users.updateProfileAccess"],
    summary: "Desativar conta operacional e invalidar sessões.",
  },
  {
    code: "system.configure",
    resource: "system",
    action: "configure",
    minScope: "global",
    readOnly: false,
    endpoints: ["system.updateSettings"],
    summary: "Alterar configurações globais sob autorização Super Administrador.",
  },
] as const;

export const LEAST_PRIVILEGE_BY_CODE = new Map<string, LeastPrivilegeEntry>(
  LEAST_PRIVILEGE_MATRIX.map(entry => [entry.code, entry]),
);

/**
 * Verify that every permission code granted by a role or profile is explicitly
 * documented in the least-privilege matrix and matches resource.action format.
 */
export function findUnmappedPermissions(codes: Iterable<string>): string[] {
  const missing: string[] = [];
  for (const code of codes) {
    if (!LEAST_PRIVILEGE_BY_CODE.has(code)) missing.push(code);
  }
  return missing;
}
