import { and, eq } from "drizzle-orm";
import { formSubmissions } from "../../drizzle/formsSchema";
import { incidentAssignments, teams, type User } from "../../drizzle/schema";
import { getAccessSnapshot } from "../accessControl";
import { ENV } from "../_core/env";
import { requiresManagedProfile } from "../managedProfilePolicy";
import { mustUseDynamicAuthorization } from "../../shared/homologationProfiles";
import { assertCanReadIncident } from "../authorization";
import { getDb } from "../db";
import { getIncidentForTenant, listAuthorizedTenants } from "../tenantOperational";
import { evaluateFormPermission, type FormPermission } from "./formAccess";
import { formsServiceFactory } from "./formsFactory";
import { createTransactionalFormsService } from "./formTransactionalService";
import { lockFormWrite } from "./formWriteAuthorization";
import { requireOperationalSessionIdentity } from "../localAuth";
import type { Request } from "express";
import { resolveFormTenantId } from "./formTenantResolver";
import { createFormsRequestContext, type FormsContextPorts } from "./formsTrpcContext";

export type FormsRuntimeDependencies = {
  findTeamOrganizationId(teamId: number): Promise<number | null | undefined>;
  getAccessSnapshot(userId: number): Promise<{
    assignments: unknown[];
    permissions: Set<string>;
    hasHistoricQaRole?: boolean;
    hasAssignmentHistory?: boolean;
  }>;
  findAuthorizedOrganizationIds?(user: User): Promise<number[]>;
  assertIncidentScope(user: User, tenantId: number, incidentId: string): Promise<void>;
  resolveIncidentStatus?(user: User, tenantId: number, incidentId: string): Promise<string>;
  resolveSubmissionIncidentStatus?(user: User, tenantId: number, submissionId: number): Promise<string | undefined>;
  resolveIncidentCategory?(user: User, tenantId: number, incidentId: string): Promise<string>;
  assertFieldActivityScope(user: User, tenantId: number, fieldActivityId: string): Promise<void>;
  assertSubmissionScope(user: User, tenantId: number, submissionId: number): Promise<void>;
  createService: FormsContextPorts["createService"];
  createRequestService?(tenantId:number,user:User,req?:FormsRuntimeRequest):ReturnType<FormsContextPorts["createService"]>;
};

type FormsRuntimeRequest = { headers?: Record<string, string | string[] | undefined> };

async function findTeamOrganizationId(teamId: number) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível para resolver tenant de formulários.");
  const row = (await db.select({ organizationId: teams.organizationId }).from(teams).where(eq(teams.id, teamId)).limit(1))[0];
  return row?.organizationId ?? null;
}

function authorizedOrganizationIds(assignments: unknown[]) {
  const ids = assignments.flatMap(assignment => {
    if (!assignment || typeof assignment !== "object" || !("organizationId" in assignment)) return [];
    const organizationId = (assignment as { organizationId?: unknown }).organizationId;
    return Number.isInteger(organizationId) && Number(organizationId) > 0 ? [Number(organizationId)] : [];
  });
  return Array.from(new Set(ids));
}

function selectedTenantId(req?: FormsRuntimeRequest) {
  const raw = req?.headers?.["x-organization-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value === "" ? undefined : Number(value);
}

async function assertIncidentScope(user: User, tenantId: number, incidentId: string) {
  if (!/^\d+$/.test(incidentId)) throw new Error("Identificador da ocorrência inválido.");
  const row = await getIncidentForTenant(tenantId, Number(incidentId));
  if (!row) throw new Error("Ocorrência não encontrada no tenant.");
  assertCanReadIncident(user, row.incident);
}

async function resolveIncidentCategory(user: User, tenantId: number, incidentId: string) {
  if (!/^\d+$/.test(incidentId)) throw new Error("Identificador da ocorrência inválido.");
  const row = await getIncidentForTenant(tenantId, Number(incidentId));
  if (!row) throw new Error("Ocorrência não encontrada no tenant.");
  assertCanReadIncident(user, row.incident);
  return row.incident.category;
}

async function resolveIncidentStatus(user: User, tenantId: number, incidentId: string): Promise<string> {
  if (!/^\d+$/.test(incidentId)) throw new Error("Identificador da ocorrência inválido.");
  const row = await getIncidentForTenant(tenantId, Number(incidentId));
  if (!row) throw new Error("Ocorrência não encontrada neste tenant.");
  assertCanReadIncident(user, row.incident);
  return row.incident.status;
}
async function resolveSubmissionIncidentStatus(user: User, tenantId: number, submissionId: number): Promise<string | undefined> {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const rows = await db.select({ contextType: formSubmissions.contextType, contextId: formSubmissions.contextId })
    .from(formSubmissions).where(and(eq(formSubmissions.tenantId, tenantId), eq(formSubmissions.id, submissionId))).limit(1);
  const item = rows[0];
  if (!item) throw new Error("Submissão fora da empresa autorizada.");
  if (item.contextType !== "incident") return undefined;
  if (!item.contextId) throw new Error("Submissão sem ocorrência válida.");
  return resolveIncidentStatus(user, tenantId, item.contextId);
}

async function assertFieldActivityScope(user: User, tenantId: number, fieldActivityId: string) {
  if (!/^\d+$/.test(fieldActivityId)) throw new Error("Identificador da atividade de campo inválido.");
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível para validar atividade de campo.");
  const assignment = (await db.select({ incidentId: incidentAssignments.incidentId, teamId: incidentAssignments.teamId }).from(incidentAssignments).where(eq(incidentAssignments.id, Number(fieldActivityId))).limit(1))[0];
  if (!assignment) throw new Error("Atividade de campo não encontrada.");
  const team = (await db.select({ organizationId: teams.organizationId }).from(teams).where(eq(teams.id, assignment.teamId)).limit(1))[0];
  if (!team || team.organizationId !== tenantId) throw new Error("Atividade de campo pertence a outro tenant.");
  const row = await getIncidentForTenant(tenantId, assignment.incidentId);
  if (!row) throw new Error("Ocorrência da atividade de campo não encontrada no tenant.");
  assertCanReadIncident(user, row.incident);
  if (user.operationalRole === "agente" && user.teamId !== assignment.teamId) throw new Error("O agente só pode acessar atividades da própria equipe.");
}

async function assertSubmissionScope(user: User, tenantId: number, submissionId: number) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível para validar submissão de formulário.");
  const submission = (await db.select({ contextType: formSubmissions.contextType, contextId: formSubmissions.contextId }).from(formSubmissions).where(and(eq(formSubmissions.tenantId, tenantId), eq(formSubmissions.id, submissionId))).limit(1))[0];
  if (!submission) throw new Error("Submissão não encontrada no tenant.");
  if (submission.contextType === "incident") {
    if (!submission.contextId || !/^\d+$/.test(submission.contextId)) throw new Error("Contexto da ocorrência da submissão é inválido.");
    await assertIncidentScope(user, tenantId, submission.contextId);
  } else if (submission.contextType === "field_activity") {
    if (!submission.contextId) throw new Error("Contexto da atividade de campo da submissão é inválido.");
    await assertFieldActivityScope(user, tenantId, submission.contextId);
  }
}

export function createFormsRuntimeContextFactory(
  dependencies: FormsRuntimeDependencies = {
    findTeamOrganizationId,
    getAccessSnapshot,
    findAuthorizedOrganizationIds: async user => (await listAuthorizedTenants(user)).map(tenant => tenant.id),
    assertIncidentScope,
    resolveIncidentCategory,
    resolveIncidentStatus,
    resolveSubmissionIncidentStatus,
    assertFieldActivityScope,
    assertSubmissionScope,
    createService: tenantId => formsServiceFactory.createService(tenantId) as ReturnType<FormsContextPorts["createService"]>,
    createRequestService: (tenantId,user,req) => createTransactionalFormsService(tenantId,{
      getDb,
      authorize: async(tx,method,input)=>{
        if(!req)throw new Error("Sessão de operação obrigatória.");
        const identity=await requireOperationalSessionIdentity(req as Request,user.id);
        return lockFormWrite(tx,tenantId,user,identity,method,input);
      },
    }),

  },
) {
  return async function formsRuntimeContext(ctx: { user: User | null; req?: FormsRuntimeRequest }) {
    return createFormsRequestContext(
      ctx.user,
      {
        resolveTenantId: user => resolveFormTenantId(user, {
          findTeamOrganizationId: dependencies.findTeamOrganizationId,
          findAuthorizedOrganizationIds: async userId => {
            if (ctx.user && dependencies.findAuthorizedOrganizationIds) return dependencies.findAuthorizedOrganizationIds(ctx.user);
            return authorizedOrganizationIds((await dependencies.getAccessSnapshot(userId)).assignments);
          },
        }),
        createService: tenantId => ctx.user && dependencies.createRequestService ? dependencies.createRequestService(tenantId,ctx.user,ctx.req) : dependencies.createService(tenantId),
        assertIncidentScope: dependencies.assertIncidentScope,
        resolveIncidentStatus: dependencies.resolveIncidentStatus,
        resolveSubmissionIncidentStatus: dependencies.resolveSubmissionIncidentStatus,
        resolveIncidentCategory: dependencies.resolveIncidentCategory,
        assertFieldActivityScope: dependencies.assertFieldActivityScope,
        assertSubmissionScope: dependencies.assertSubmissionScope,
        hasPermission: async (user, permission: FormPermission) => {
          const snapshot = await dependencies.getAccessSnapshot(user.id);
          // Match the transactional authorization boundary: a managed or historic QA
          // account must never recover legacy grants merely because its last
          // active assignment was revoked or expired.
          const usesDynamicRoles = mustUseDynamicAuthorization(snapshot.assignments.length, snapshot.hasHistoricQaRole === true) ||
            requiresManagedProfile({
              role: user.role,
              openId: user.openId,
              ownerOpenId: ENV.ownerOpenId,
              hasAssignmentHistory: snapshot.hasAssignmentHistory === true,
            });
          return evaluateFormPermission({ active: user.active, operationalRole: user.operationalRole, hasDynamicAssignments: usesDynamicRoles, dynamicPermissions: snapshot.permissions }, permission);
        },
      },
      selectedTenantId(ctx.req),
    );
  };
}

export const formsRuntimeContextFactory = createFormsRuntimeContextFactory();
