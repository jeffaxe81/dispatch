import { incidentListInputSchema } from "./incidentListValidation";
import { incidentOwnershipInput, assertOwnershipRole, ownershipPermission } from "./incidentOwnershipInput";
import { assertCurrentIncidentTransition, assertExpectedIncidentStatusRevision } from "./incidentTransitionConcurrency";
import { gpsCaptureAcknowledgement, GPS_CAPTURE_ID_RE } from "./teamLocationCapture";
import { GPS_MAX_SEQUENCE, GPS_SEQUENCE_DEVICE_ID_RE } from "./teamLocationSequence";
import { assertRecentTeamLocation } from "./teamLocationFreshness";
import { assertAcceptableTeamLocationAccuracy } from "./teamLocationAccuracy";
import type { User } from "../drizzle/schema";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { EMBEDDED_APPLICATIONS } from "@shared/embeddedApplications";
import { INCIDENT_PRIORITIES, INCIDENT_STATUSES, INCIDENT_TRANSITIONS, OPERATIONAL_ROLES } from "../shared/operations";
import { WORK_SHIFT_ACTIONS } from "../shared/workShifts";
import {
  assertCanEditIncident,
  assertCanAddIncidentEvidence,
  assertCanReadIncident,
  assertCanTransitionIncident,
  assertOperation,
  assertOwnTeam,
} from "./authorization";
import { assertIntegrationApprovalAdministrator, assertGlobalPermission, assertOrganizationPermission, assertPermission, assertSuperAdministrator, assertTeamScope, getEffectiveAccess, resolveAuthorizedTeamFilter } from "./accessControl";
import { getSessionCookieOptions } from "./_core/cookies";
import { AdministrativeDelegationDenied, delegationMode, isDelegationConcurrencyError } from "./administrativeDelegationMode";
import { durableTransitionInputSchema, executeDurableTransition, getDurableQueueScope, getIncidentTenantId } from "./incidentTransitionDurableProcedure";
import { createLocalSessionToken, hashLocalPassword, loginWithLocalCredentials, normalizeUsername, requireOperationalSessionIdentity, revokeLocalSessionFromRequest } from "./localAuth";
import { systemRouter } from "./_core/systemRouter";
import { getSimulatedIntegrationsOverview } from "./integrations";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { requireActiveTenant } from "./tenantOperational";
import { listOwnDeniedPermissions } from "./deniedPermissionAudit";
import {
  assignTeamToIncident,
  addIncidentEvidence,
  assignUserRole,
  assignUserRoleWithDelegation,
  createManualUser,
  setUserLocalCredentials,
  createAccessRole,
  installHomologationProfiles,
  createAccessPermission,
  createOrganization,
  createOrganizationalUnit,
  createSimulatedWorkflowForTenant,
  confirmExternalIncidentReview,
  activateAlrtHomologationConnection,
  approveAlrtProductionReadiness,
  createSimulatedIntegrationConnection,
  createSimulatedIntegrationCredential,
  createSimulatedIntegrationWebhook,
  deleteSimulatedWorkflowForTenant,
  deleteSimulatedIntegrationConnection,
  deleteSimulatedIntegrationCredential,
  deleteSimulatedIntegrationWebhook,
  executeSimulatedWorkflow,
  getSimulatedWorkflowForTenant,
  getSimulatedWorkflowExecutionForTenant,
  updateOrganization,
  updateOrganizationalUnit,
  createTeam,
  createVehicle,
  createIncident,
  permanentlyDeleteIncident,
  getOperationalMapSettings,
  getOwnCurrentWorkShift,
  listOwnWorkShiftHistory,
  controlOwnWorkShift,
  listOwnShiftHandoffCandidates,
  listOwnPendingShiftHandoffs,
  requestOwnShiftHandoff,
  confirmOwnShiftHandoff,
  getOwnProfilePhoto,
  getSolutionResetPreview,
  getSimulatedIntegrationMetrics,
  getImportedOpenapiSpec,
  generateSimulatedConnectorFromOpenapiOperation,
  importSimulatedOpenapiSpec,
  listFutureGeneralSettingEntries,
  listEvidenceReconciliationCandidates,
  listProfilePhotoReconciliationCandidates,
  listEvidenceIntegrityReview,
  listOperationLogs,
  getDashboardData,
  hasAnyOrganization,
  getOperationalReport,
  auditOperationalReportExport,
  listDashboardSavedFilters,
  saveDashboardFilter,
  deleteDashboardFilter,
  listHelpFavorites,
  addHelpFavorite,
  removeHelpFavorite,
  listOwnFaqSuggestions,
  createFaqSuggestion,
  getIncidentAudit,
  getIncidentById,
  getIncidentTimeline,
  listIncidents,
  listIncidentEvidence,
  listAccessPermissions,
  listAccessRoles,
  listIntegrationEventCatalog,
  listAlrtIngressTestLog,
  listImportedOpenapiSpecs,
  listExternalIncidentReviews,
  listSanitizedIntegrationLogs,
  listSimulatedIntegrationConnections,
  listSimulatedIntegrationCredentials,
  listSimulatedIntegrationWebhooks,
  listSimulatedWorkflowExecutionsForTenant,
  listOrganizationsAndUnits,
  listSimulatedWorkflowsForTenant,
  listTeams,
  listUsersWithAccess,
  listVehicles,
  listUsersForAdministration,
  recordTeamLocation,
  respondToAssignment,
  changeIncidentOwnership,
  transitionIncident,
  transitionIncidentDurableLab,
  updateAccessRole,
  updateIncident,
  updateOperationalUser,
  updateUserProfileAccess,
  uploadUserProfilePhoto,
  setUserRoleAssignmentActive,
  setUserRoleAssignmentActiveFromAuthenticatedSession,
  setSimulatedWorkflowActive,
  retrySimulatedWorkflowExecution,
  simulateOpenapiOperationTest,
  updateTeamShift,
  updateTeamStatus,
  updateGeneralMapSettings,
  resetSolutionOperationalData,
  updateSimulatedWorkflowForTenant,
  updateSimulatedIntegrationConnection,
  updateVehicleStatus,
} from "./db";
import { getInternalOpenapiCatalog } from "./openapi";
import { OsrmRouteProvider } from "./routingProvider";
import { rankTeamCandidates } from "./gisService";

const roleEnum = z.enum(OPERATIONAL_ROLES);
const statusEnum = z.enum(INCIDENT_STATUSES);
const priorityEnum = z.enum(INCIDENT_PRIORITIES);
const originEnum = z.enum(["central", "telefone", "chat", "video", "sensor", "agente", "integracao"]);
const paginationInput = z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(25) });
const accessScopeEnum = z.enum(["global", "organizacao", "unidade", "departamento", "grupo", "equipe"]);
const reportFiltersInput = z.object({ startDate: z.coerce.date().optional(), endDate: z.coerce.date().optional(), teamId: z.number().int().positive().optional() });

const operationalProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!ctx.user?.active) throw new TRPCError({ code: "FORBIDDEN", message: "Usuário operacional inativo." });
  return next({ ctx: { ...ctx, user: ctx.user } });
});

function administrativeDelegationEnabled() {
  const mode = delegationMode({
    AXE_DELEGATION_HOMOLOGATION_ENABLED: process.env.AXE_DELEGATION_HOMOLOGATION_ENABLED,
    AXE_RUNTIME_ENV: process.env.AXE_RUNTIME_ENV,
    AXE_DEPLOYMENT_STAGE: process.env.AXE_DEPLOYMENT_STAGE,
  });
  if (mode === "blocked")
    throw new TRPCError({ code: "FORBIDDEN", message: "Modo de delegação não autorizado neste ambiente." });
  return mode === "delegated";
}

async function executeDelegatedMutation<T>(
  req: Parameters<typeof requireOperationalSessionIdentity>[0],
  actorUserId: number,
  execute: (session: Awaited<ReturnType<typeof requireOperationalSessionIdentity>>) => Promise<T>,
): Promise<T> {
  let session: Awaited<ReturnType<typeof requireOperationalSessionIdentity>>;
  try {
    session = await requireOperationalSessionIdentity(req, actorUserId);
  } catch {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sessão de operação inválida. Entre novamente." });
  }
  try {
    return await execute(session);
  } catch (error) {
    if (error instanceof AdministrativeDelegationDenied)
      throw new TRPCError({ code: "FORBIDDEN", message: "Delegação administrativa não autorizada." });
    if (isDelegationConcurrencyError(error))
      throw new TRPCError({ code: "CONFLICT", message: "Operação concorrente não concluída. Atualize os dados antes de tentar novamente." });
    // Do not expose SQL, session identifiers or database error details.
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Não foi possível concluir a delegação administrativa." });
  }
}

function requireIncident(result: Awaited<ReturnType<typeof getIncidentById>>) {
  if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Ocorrência não encontrada." });
  return result.incident;
}

// Explicit allowlist at the API boundary. A new column in users must not
// automatically become a client-visible field. Credential material remains
// available only to the internal authentication/persistence implementation.
function publicUser(user: User) {
  return {
    id: user.id,
    openId: user.openId,
    username: user.username,
    name: user.name,
    email: user.email,
    loginMethod: user.loginMethod,
    role: user.role,
    operationalRole: user.operationalRole,
    teamId: user.teamId,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastSignedIn: user.lastSignedIn,
  };
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user ? publicUser(ctx.user) : null),
    login: publicProcedure.input(z.object({ username: z.string().trim().min(3).max(64), password: z.string().min(12).max(256) })).mutation(async ({ ctx, input }) => {
      const user = await loginWithLocalCredentials(input);
      const token = await createLocalSessionToken(user.id, user.passwordHash!);
      ctx.res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(ctx.req), maxAge: 8 * 60 * 60 * 1000 });
      return { id: user.id, name: user.name, username: user.username, role: user.role, operationalRole: user.operationalRole };
    }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      // Persist revocation BEFORE acknowledging logout, including in other
      // backend instances. On storage failure the mobile client stays fenced.
      await revokeLocalSessionFromRequest(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, getSessionCookieOptions(ctx.req));
      return { success: true } as const;
    }),
  }),
  workShifts: router({
    handoffCandidates: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "work_shifts.control");
      const tenantId = await requireActiveTenant(ctx.user, ctx.req);
      if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Equipe ativa obrigatória." });
      return listOwnShiftHandoffCandidates({ actorUserId: ctx.user.id, teamId: ctx.user.teamId, tenantId });
    }),
    pendingHandoffs: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "work_shifts.control");
      const tenantId = await requireActiveTenant(ctx.user, ctx.req);
      if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Equipe ativa obrigatória." });
      return listOwnPendingShiftHandoffs({ actorUserId: ctx.user.id, teamId: ctx.user.teamId, tenantId });
    }),
    requestHandoff: operationalProcedure.input(z.object({
      recipientUserId: z.number().int().positive(), note: z.string().trim().min(10).max(1000),
    })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "work_shifts.control");
      const tenantId = await requireActiveTenant(ctx.user, ctx.req);
      if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Equipe ativa obrigatória." });
      return requestOwnShiftHandoff({ actorUserId: ctx.user.id, teamId: ctx.user.teamId, tenantId, ...input });
    }),
    confirmHandoff: operationalProcedure.input(z.object({ requestId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "work_shifts.control");
      const tenantId = await requireActiveTenant(ctx.user, ctx.req);
      if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Equipe ativa obrigatória." });
      return confirmOwnShiftHandoff({ actorUserId: ctx.user.id, teamId: ctx.user.teamId, tenantId, ...input });
    }),
    current: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "work_shifts.view");
      return getOwnCurrentWorkShift(ctx.user.id);
    }),
    history: operationalProcedure.input(paginationInput).query(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "work_shifts.view");
      return listOwnWorkShiftHistory({ userId: ctx.user.id, ...input });
    }),
    control: operationalProcedure
      .input(z.object({ action: z.enum(WORK_SHIFT_ACTIONS) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "work_shifts.control");
        return controlOwnWorkShift({
          userId: ctx.user.id,
          teamId: ctx.user.teamId,
          action: input.action,
        });
      }),
  }),
  dashboard: router({
    summary: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "occurrences.view");
      return getDashboardData(ctx.user.operationalRole === "agente" ? ctx.user.teamId ?? -1 : undefined);
    }),
  }),
  reports: router({
    overview: operationalProcedure.input(reportFiltersInput).query(async ({ ctx, input }) => {
      const teamId = await resolveAuthorizedTeamFilter(ctx.user, input.teamId, "reports.view");
      return getOperationalReport({ ...input, teamId });
    }),
    export: operationalProcedure.input(reportFiltersInput.extend({ format: z.enum(["csv", "pdf"]) })).mutation(async ({ ctx, input }) => {
      const teamId = await resolveAuthorizedTeamFilter(ctx.user, input.teamId, "reports.export");
      const report = await getOperationalReport({ startDate: input.startDate, endDate: input.endDate, teamId });
      await auditOperationalReportExport({ actorUserId: ctx.user.id, format: input.format, report });
      return { success: true, generatedAt: report.generatedAt };
    }),
    savedFilters: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertPermission(ctx.user, "reports.view");
        return listDashboardSavedFilters(ctx.user.id);
      }),
      save: operationalProcedure.input(reportFiltersInput.extend({ name: z.string().trim().min(2).max(120), isDefault: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "reports.view");
        if (input.teamId) await assertTeamScope(ctx.user, input.teamId, "reports.view");
        return saveDashboardFilter({ userId: ctx.user.id, ...input });
      }),
      delete: operationalProcedure.input(z.object({ filterId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "reports.view");
        await deleteDashboardFilter({ userId: ctx.user.id, filterId: input.filterId });
        return { success: true };
      }),
    }),
  }),
  help: router({
    favorites: router({
      list: operationalProcedure.query(({ ctx }) => listHelpFavorites(ctx.user.id)),
      add: operationalProcedure.input(z.object({ contentType: z.enum(["manual", "faq"]), contentId: z.string().trim().regex(/^[a-z0-9-]{2,80}$/) })).mutation(({ ctx, input }) => addHelpFavorite({ userId: ctx.user.id, ...input })),
      remove: operationalProcedure.input(z.object({ contentType: z.enum(["manual", "faq"]), contentId: z.string().trim().regex(/^[a-z0-9-]{2,80}$/) })).mutation(async ({ ctx, input }) => {
        await removeHelpFavorite({ userId: ctx.user.id, ...input });
        return { success: true };
      }),
    }),
    suggestions: router({
      listMine: operationalProcedure.query(({ ctx }) => listOwnFaqSuggestions(ctx.user.id)),
      create: operationalProcedure.input(z.object({ question: z.string().trim().min(10).max(280), detail: z.string().trim().max(2000).optional() })).mutation(({ ctx, input }) => createFaqSuggestion({ userId: ctx.user.id, ...input })),
    }),
  }),
  integrations: router({
    overview: operationalProcedure.query(async ({ ctx }) => {
      await assertGlobalPermission(ctx.user, "integrations.view");
      return getSimulatedIntegrationsOverview(await getSimulatedIntegrationMetrics());
    }),
    embeddedApplications: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertPermission(ctx.user, "embedded_apps.view");
        return EMBEDDED_APPLICATIONS.filter(application => application.enabled);
      }),
      adminList: operationalProcedure.query(async ({ ctx }) => {
        await assertPermission(ctx.user, "embedded_apps.manage");
        return EMBEDDED_APPLICATIONS;
      }),
    }),
    events: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "integrations.view");
      return listIntegrationEventCatalog();
    }),
    ingressTestLog: operationalProcedure.input(z.object({ limit: z.number().int().min(1).max(100).default(25) })).query(async ({ ctx, input }) => {
      await assertGlobalPermission(ctx.user, "integrations.view");
      return listAlrtIngressTestLog(input.limit);
    }),
    externalReviews: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertGlobalPermission(ctx.user, "integrations.view");
        return listExternalIncidentReviews();
      }),
      confirm: operationalProcedure.input(z.object({ reviewId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "occurrences.create");
        const organizationId = await requireActiveTenant(ctx.user, ctx.req);
        await assertOrganizationPermission(ctx.user, "occurrences.create", organizationId);
        return confirmExternalIncidentReview({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    }),
    connections: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertGlobalPermission(ctx.user, "integrations.view");
        return listSimulatedIntegrationConnections();
      }),
      create: operationalProcedure.input(z.object({ code: z.string().trim().min(3).max(100), name: z.string().trim().min(3).max(180), description: z.string().trim().max(5000).nullable().optional(), connectionType: z.string().trim().min(2).max(80), baseUrl: z.string().trim().max(2048).nullable().optional() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "integrations.manage");
        return createSimulatedIntegrationConnection({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      activateAlrtHomologation: operationalProcedure.mutation(async ({ ctx }) => {
        await assertPermission(ctx.user, "integrations.manage");
        return activateAlrtHomologationConnection({ actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      approveAlrtProductionReadiness: operationalProcedure.mutation(async ({ ctx }) => {
        await assertIntegrationApprovalAdministrator(ctx.user);
        return approveAlrtProductionReadiness({ actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      update: operationalProcedure.input(z.object({ connectionId: z.number().int().positive(), code: z.string().trim().min(3).max(100), name: z.string().trim().min(3).max(180), description: z.string().trim().max(5000).nullable().optional(), connectionType: z.string().trim().min(2).max(80), baseUrl: z.string().trim().max(2048).nullable().optional() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "integrations.manage");
        await updateSimulatedIntegrationConnection({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
      delete: operationalProcedure.input(z.object({ connectionId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "integrations.manage");
        await deleteSimulatedIntegrationConnection({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    }),
    webhooks: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertGlobalPermission(ctx.user, "webhook.manage");
        return listSimulatedIntegrationWebhooks();
      }),
      create: operationalProcedure.input(z.object({ name: z.string().trim().min(3).max(180), method: z.enum(["POST", "PUT", "PATCH"]).default("POST"), path: z.string().trim().min(2).max(255), workflowId: z.number().int().positive().nullable().optional(), allowedIps: z.array(z.string().trim().min(3).max(64)).max(30).nullable().optional() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "webhook.manage");
        return createSimulatedIntegrationWebhook({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      delete: operationalProcedure.input(z.object({ webhookId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "webhook.manage");
        await deleteSimulatedIntegrationWebhook({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    }),
    credentials: router({
      list: operationalProcedure.query(async ({ ctx }) => {
        await assertGlobalPermission(ctx.user, "credentials.manage");
        return listSimulatedIntegrationCredentials();
      }),
      create: operationalProcedure.input(z.object({ name: z.string().trim().min(3).max(180), credentialType: z.string().trim().min(2).max(80), description: z.string().trim().max(5000).nullable().optional() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "credentials.manage");
        return createSimulatedIntegrationCredential({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      delete: operationalProcedure.input(z.object({ credentialId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "credentials.manage");
        await deleteSimulatedIntegrationCredential({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    }),
    logs: operationalProcedure.input(z.object({ workflowId: z.number().int().positive().optional(), level: z.enum(["info", "aviso", "erro"]).optional(), limit: z.number().int().min(1).max(200).optional() }).optional()).query(async ({ ctx, input }) => {
      await assertGlobalPermission(ctx.user, "logs.view");
      return listSanitizedIntegrationLogs(input ?? {});
    }),
    openapi: router({
      internal: operationalProcedure.query(async ({ ctx }) => {
        await assertPermission(ctx.user, "apidocs.view");
        return getInternalOpenapiCatalog();
      }),
      specs: operationalProcedure.query(async ({ ctx }) => {
        await assertGlobalPermission(ctx.user, "apidocs.view");
        return listImportedOpenapiSpecs();
      }),
      spec: operationalProcedure.input(z.object({ specId: z.number().int().positive() })).query(async ({ ctx, input }) => {
        await assertGlobalPermission(ctx.user, "apidocs.view");
        return getImportedOpenapiSpec(input.specId);
      }),
      import: operationalProcedure.input(z.object({ document: z.string().min(1).max(1_000_000), format: z.enum(["auto", "json", "yaml"]).default("auto") })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "apidocs.test");
        return importSimulatedOpenapiSpec({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      generateConnector: operationalProcedure.input(z.object({ operationId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "apidocs.test");
        await assertPermission(ctx.user, "integrations.manage");
        return generateSimulatedConnectorFromOpenapiOperation({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
      testSimulation: operationalProcedure.input(z.object({ operationId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "apidocs.test");
        return simulateOpenapiOperationTest({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    }),
  }),
  workflows: router({
    list: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "workflow.view");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.view", organizationId);
      return listSimulatedWorkflowsForTenant(organizationId);
    }),
    get: operationalProcedure.input(z.object({ workflowId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.view");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.view", organizationId);
      return getSimulatedWorkflowForTenant(input.workflowId, organizationId);
    }),
    create: operationalProcedure.input(z.object({ name: z.string().trim().min(3).max(180), description: z.string().trim().max(5000).nullable().optional() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.create");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.create", organizationId);
      return createSimulatedWorkflowForTenant({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
    }),
    update: operationalProcedure.input(z.object({ workflowId: z.number().int().positive(), name: z.string().trim().min(3).max(180), description: z.string().trim().max(5000).nullable().optional(), definition: z.unknown().optional(), changeSummary: z.string().trim().max(500).nullable().optional() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.edit");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.edit", organizationId);
      return updateSimulatedWorkflowForTenant({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
    }),
    setActive: operationalProcedure.input(z.object({ workflowId: z.number().int().positive(), active: z.boolean() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.activate");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.activate", organizationId);
      await setSimulatedWorkflowActive({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      return { success: true };
    }),
    delete: operationalProcedure.input(z.object({ workflowId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.delete");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.delete", organizationId);
      await deleteSimulatedWorkflowForTenant({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      return { success: true };
    }),
    executions: operationalProcedure.input(z.object({ workflowId: z.number().int().positive().optional(), limit: z.number().int().min(1).max(100).optional() }).optional()).query(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "logs.view");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "logs.view", organizationId);
      return listSimulatedWorkflowExecutionsForTenant(organizationId, input ?? {});
    }),
    execution: operationalProcedure.input(z.object({ executionId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "logs.view");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "logs.view", organizationId);
      return getSimulatedWorkflowExecutionForTenant(input.executionId, organizationId);
    }),
    execute: operationalProcedure.input(z.object({ workflowId: z.number().int().positive(), simulateFailure: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.execute");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.execute", organizationId);
      return executeSimulatedWorkflow({ workflowId: input.workflowId, organizationId, actorUserId: ctx.user.id, inputData: input.simulateFailure ? { simulateFailure: true } : {} }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
    }),
    retryExecution: operationalProcedure.input(z.object({ executionId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "workflow.execute");
      const organizationId = await requireActiveTenant(ctx.user, ctx.req);
      await assertOrganizationPermission(ctx.user, "workflow.execute", organizationId);
      return retrySimulatedWorkflowExecution({ ...input, organizationId, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
    }),
  }),
  incidents: router({
    list: operationalProcedure
      .input(incidentListInputSchema)
      .query(async ({ ctx, input }) => {
        if (input.unassignedOnly) throw new TRPCError({code:"FORBIDDEN",message:"Consulta sem equipe exige roteador com escopo de tenant."});
        // Never broaden a scoped user's incident list when the team filter
        // is missing. A legacy role cannot bypass the effective RBAC scope.
        const teamId = await resolveAuthorizedTeamFilter(ctx.user, input.teamId, "occurrences.view");
        if (input.snapshot) throw new TRPCError({ code: "FORBIDDEN", message: "Snapshot exige roteador com escopo de tenant." });
        return await listIncidents({ ...input, teamId }) as Awaited<ReturnType<typeof listIncidents>> & { nextCursor?: string | null };
      }),
    get: operationalProcedure.input(z.object({ incidentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const result = await getIncidentById(input.incidentId);
      const incident = requireIncident(result);
      await assertPermission(ctx.user, "occurrences.view");
      if (incident.assignedTeamId) await assertTeamScope(ctx.user, incident.assignedTeamId, "occurrences.view");
      assertCanReadIncident(ctx.user, incident);
      return result;
    }),
    create: operationalProcedure
      .input(z.object({
        category: z.string().trim().min(3).max(160),
        priority: priorityEnum,
        origin: originEnum,
        requesterName: z.string().trim().max(200).optional(),
        requesterContact: z.string().trim().max(80).optional(),
        description: z.string().trim().min(5).max(5000),
        address: z.string().trim().min(5).max(500),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "occurrences.create");
        return createIncident({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    update: operationalProcedure
      .input(z.object({
        incidentId: z.number().int().positive(),
        category: z.string().trim().min(3).max(160).optional(),
        priority: priorityEnum.optional(),
        priorityChangeReason: z.string().trim().max(500).optional(),
        requesterName: z.string().trim().max(200).nullable().optional(),
        requesterContact: z.string().trim().max(80).nullable().optional(),
        description: z.string().trim().min(5).max(5000).optional(),
        address: z.string().trim().min(5).max(500).optional(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "occurrences.edit");
        assertCanEditIncident(ctx.user, requireIncident(await getIncidentById(input.incidentId)));
        return updateIncident({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    permanentlyDelete: operationalProcedure
      .input(z.object({ incidentId: z.number().int().positive(), reason: z.string().trim().min(10).max(1000) }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        return permanentlyDeleteIncident({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    transition: operationalProcedure
      .input(z.object({ incidentId: z.number().int().positive(), nextStatus: statusEnum, expectedStatus: statusEnum.optional(), expectedStatusRevision: z.number().int().positive().optional(), note: z.string().trim().min(3).max(1000) }))
      .mutation(async ({ ctx, input }) => {
        const incident = requireIncident(await getIncidentById(input.incidentId));
        await assertPermission(ctx.user, input.nextStatus === "concluida" ? "occurrences.close" : "occurrences.transition");
        if (incident.assignedTeamId) await assertTeamScope(ctx.user, incident.assignedTeamId, input.nextStatus === "concluida" ? "occurrences.close" : "occurrences.transition");
        assertCanTransitionIncident(ctx.user, incident, input.nextStatus);
        assertExpectedIncidentStatusRevision(incident.statusRevision,input.expectedStatusRevision);
        if(input.expectedStatus!==undefined && incident.status!==input.expectedStatus)
          assertCurrentIncidentTransition(incident.status,input.nextStatus,input.expectedStatus);
        if (!INCIDENT_TRANSITIONS[incident.status].includes(input.nextStatus)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Transição de status inválida." });
        }
        return transitionIncident({ ...input, actorUserId: ctx.user.id, expectedAssignedTeamId: incident.assignedTeamId, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    durableQueueScope: operationalProcedure.query(({ctx}) => getDurableQueueScope(ctx)),
    // F284 — laboratory-only durable command (gate in transitionIncidentDurableLab).
    transitionDurable: operationalProcedure
      .input(durableTransitionInputSchema)
      .mutation(async ({ ctx, input }) => {
        const incident = requireIncident(await getIncidentById(input.incidentId));
        const permission = input.nextStatus === "concluida" ? "occurrences.close" : "occurrences.transition";
        await assertPermission(ctx.user, permission);
        if (incident.assignedTeamId !== input.expectedAssignedTeamId) {
          throw new TRPCError({ code: "CONFLICT", message: "Ocorrência não está mais vinculada à equipe informada." });
        }
        await assertTeamScope(ctx.user, incident.assignedTeamId, permission);
        // Receipt lookup precedes CAS inside the locked transaction. A committed
        // command may be replayed even after its original revision has advanced.
        return executeDurableTransition({
          ctx, input, tenantId: await getIncidentTenantId(input.incidentId),
          transitionIncidentDurableLab,
          session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id),
        });
      }),
    assign: operationalProcedure
      .input(z.object({ incidentId: z.number().int().positive(), teamId: z.number().int().positive(), vehicleId: z.number().int().positive().optional(), estimatedArrivalMinutes: z.number().int().min(1).max(720).optional(), expectedStatusRevision: z.number().int().positive().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "dispatch.create");
        await assertTeamScope(ctx.user, input.teamId, "dispatch.create");
        const incident = requireIncident(await getIncidentById(input.incidentId));
        if (input.expectedStatusRevision !== undefined) assertExpectedIncidentStatusRevision(incident.statusRevision, input.expectedStatusRevision);
        if (!(incident.status === "triagem" || incident.status === "aguardando_despacho")) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "A ocorrência não está disponível para despacho." });
        }
        return assignTeamToIncident({ ...input, expectedStatusRevision: input.expectedStatusRevision ?? incident.statusRevision, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    changeOwnership: operationalProcedure.input(incidentOwnershipInput).mutation(async ({ ctx, input }) => {
      assertOwnershipRole(ctx.user.operationalRole, input.action);
      await assertPermission(ctx.user, ownershipPermission(input.action));
      const expectedTenantId = await requireActiveTenant(ctx.user, ctx.req);
      return changeIncidentOwnership({operation:input,actorUserId:ctx.user.id,expectedTenantId,
        expectedActor:{role:ctx.user.role,operationalRole:ctx.user.operationalRole,teamId:ctx.user.teamId},
        session:await requireOperationalSessionIdentity(ctx.req,ctx.user.id)});
    }),
    respondToAssignment: operationalProcedure
      .input(z.object({ incidentId: z.number().int().positive(), accepted: z.boolean(), note: z.string().trim().max(1000).optional(), expectedStatusRevision: z.number().int().positive().optional() }))
      .mutation(async ({ ctx, input }) => {
        if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Agente sem equipe vinculada." });
        await assertTeamScope(ctx.user, ctx.user.teamId, "occurrences.transition");
        assertOwnTeam(ctx.user, ctx.user.teamId);
        assertCanReadIncident(ctx.user, requireIncident(await getIncidentById(input.incidentId)));
        return respondToAssignment({ ...input, teamId: ctx.user.teamId, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    evidence: router({
      list: operationalProcedure.input(z.object({ incidentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
        const incident = requireIncident(await getIncidentById(input.incidentId));
        await assertPermission(ctx.user, "occurrences.view");
        if (incident.assignedTeamId) await assertTeamScope(ctx.user, incident.assignedTeamId, "occurrences.view");
        assertCanReadIncident(ctx.user, incident);
        return listIncidentEvidence(input.incidentId);
      }),
      upload: operationalProcedure.input(z.object({ incidentId: z.number().int().positive(), fileName: z.string().trim().min(1).max(255), contentType: z.enum(["image/jpeg", "image/png", "image/webp", "application/pdf"]), description: z.string().trim().max(1000).nullable().optional(), dataBase64: z.string().min(4).max(11_200_000) })).mutation(async ({ ctx, input }) => {
        if (!ctx.user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Agente sem equipe vinculada." });
        await assertPermission(ctx.user, "occurrences.view");
        const incident = requireIncident(await getIncidentById(input.incidentId));
        await assertTeamScope(ctx.user, ctx.user.teamId, "occurrences.view");
        assertCanAddIncidentEvidence(ctx.user, incident);
        return addIncidentEvidence({ ...input, teamId: ctx.user.teamId, actorUserId: ctx.user.id, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    }),
    timeline: operationalProcedure.input(z.object({ incidentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const incident = requireIncident(await getIncidentById(input.incidentId));
      await assertPermission(ctx.user, "occurrences.view");
      if (incident.assignedTeamId) await assertTeamScope(ctx.user, incident.assignedTeamId, "occurrences.view");
      assertCanReadIncident(ctx.user, incident);
      return getIncidentTimeline(input.incidentId);
    }),
    audit: operationalProcedure.input(z.object({ incidentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await assertPermission(ctx.user, "audit.view");
      return getIncidentAudit(input.incidentId);
    }),
    export: operationalProcedure
      .input(z.object({ search: z.string().trim().max(120).optional(), status: statusEnum.optional(), priority: priorityEnum.optional(), teamId: z.number().int().positive().optional() }))
      .query(async ({ ctx, input }) => {
        const teamId = await resolveAuthorizedTeamFilter(ctx.user, input.teamId, "reports.export");
        const result = await listIncidents({ ...input, teamId, page: 1, pageSize: 100 });
        return result.rows.map(({ incident, teamCode }) => ({
          codigo: incident.code,
          situacao: incident.status,
          prioridade: incident.priority,
          tipificacao: incident.category,
          endereco: incident.address,
          equipe: teamCode ?? "",
          criadoEm: incident.createdAt.toISOString(),
        }));
      }),
  }),
  audit: router({
    operations: operationalProcedure
      .input(paginationInput.extend({ resourceType: z.string().trim().min(2).max(80).optional(), search: z.string().trim().max(120).optional() }))
      .query(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "audit.view");
        return listOperationLogs(input);
      }),
  }),
  teams: router({
    list: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "teams.view");
      return listTeams(ctx.user.operationalRole === "agente" ? ctx.user.teamId ?? -1 : undefined);
    }),
    create: operationalProcedure
      .input(z.object({ code: z.string().trim().min(2).max(32), name: z.string().trim().min(3).max(160), agency: z.string().trim().min(3).max(160), organizationId: z.number().int().positive().nullable().optional(), organizationalUnitId: z.number().int().positive().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "teams.manage");
        return createTeam({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    updateStatus: operationalProcedure
      .input(z.object({ teamId: z.number().int().positive(), status: z.enum(["disponivel", "em_deslocamento", "em_atendimento", "pausada", "indisponivel"]) }))
      .mutation(async ({ ctx, input }) => {
        await assertTeamScope(ctx.user, input.teamId, "teams.manage");
        if (ctx.user.operationalRole === "agente") assertOwnTeam(ctx.user, input.teamId);
        await updateTeamStatus({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    updateShift: operationalProcedure
      .input(z.object({ teamId: z.number().int().positive(), action: z.enum(["start", "pause", "resume", "end"]) }))
      .mutation(async ({ ctx, input }) => {
        await assertTeamScope(ctx.user, input.teamId, "teams.manage");
        if (ctx.user.operationalRole === "agente") assertOwnTeam(ctx.user, input.teamId);
        await updateTeamShift({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    recordLocation: operationalProcedure
      .input(z.object({
        teamId: z.number().int().positive(),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracyMeters: z.number().min(0).max(10000).optional(),
        speedMetersPerSecond: z.number().min(0).max(150).optional(),
        headingDegrees: z.number().min(0).max(360).optional(),
        captureId: z.string().regex(GPS_CAPTURE_ID_RE).optional(), sequence: z.number().int().min(1).max(GPS_MAX_SEQUENCE).optional(), deviceId: z.string().regex(GPS_SEQUENCE_DEVICE_ID_RE).optional(), capturedAt: z.date(),
      }))
      .mutation(async ({ ctx, input }) => {
        await assertTeamScope(ctx.user, input.teamId, "occurrences.transition");
        assertOwnTeam(ctx.user, input.teamId);
        assertRecentTeamLocation(input.capturedAt);
        assertAcceptableTeamLocationAccuracy(input.accuracyMeters);
        await recordTeamLocation({ ...input, userId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return gpsCaptureAcknowledgement(input.captureId);
      }),
  }),
  vehicles: router({
    list: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "vehicles.view");
      return listVehicles();
    }),
    create: operationalProcedure
      .input(z.object({ prefix: z.string().trim().min(2).max(32), licensePlate: z.string().trim().min(5).max(16), model: z.string().trim().max(120).optional(), type: z.string().trim().min(2).max(80), teamId: z.number().int().positive().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "vehicles.manage");
        return createVehicle({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    updateStatus: operationalProcedure
      .input(z.object({ vehicleId: z.number().int().positive(), status: z.enum(["operacional", "manutencao", "indisponivel"]) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "vehicles.manage");
        await updateVehicleStatus({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
  }),
  administration: router({
    users: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "users.view");
      const rows = await listUsersForAdministration();
      return rows.map(row => ({ ...row, user: publicUser(row.user) }));
    }),
    updateUser: operationalProcedure
      .input(z.object({ userId: z.number().int().positive(), operationalRole: roleEnum, teamId: z.number().int().positive().nullable().optional(), active: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "users.edit");
        await updateOperationalUser({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
  }),
  access: router({
    me: operationalProcedure.query(({ ctx }) => getEffectiveAccess(ctx.user)),
    myDeniedPermissions: operationalProcedure.input(z.object({ limit: z.number().int().min(1).max(100).default(20) })).query(({ ctx, input }) => listOwnDeniedPermissions(ctx.user.id, input.limit)),
    bootstrapState: operationalProcedure.query(async ({ ctx }) => {
      const [organizationExists, access] = await Promise.all([
        hasAnyOrganization(),
        getEffectiveAccess(ctx.user),
      ]);
      return {
        organizationExists,
        canInitialize: !organizationExists && access.isSuperAdministrator,
      };
    }),
    initializeOrganization: operationalProcedure
      .input(z.object({ code: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(48), name: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        if (await hasAnyOrganization()) {
          throw new TRPCError({ code: "CONFLICT", message: "A configuração inicial já foi concluída. Use Administração → Escopos organizacionais para gerenciar empresas." });
        }
        try {
          return await createOrganization({ ...input, actorUserId: ctx.user.id, initializeOnly: true }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        } catch (error) {
          if (isDelegationConcurrencyError(error)) throw new TRPCError({ code: "CONFLICT", message: "Configuração inicial concorrente. Atualize os dados." });
          throw error;
        }
      }),
    roles: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "roles.view");
      return listAccessRoles();
    }),
    permissions: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "roles.view");
      return listAccessPermissions();
    }),
    createPermission: operationalProcedure
      .input(z.object({ code: z.string().trim().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/).min(3).max(120), resource: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(80), action: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(80), description: z.string().trim().min(3).max(1000).optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        await assertPermission(ctx.user, "roles.create");
        return createAccessPermission({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    scopes: operationalProcedure.query(async ({ ctx }) => {
      await assertPermission(ctx.user, "roles.view");
      return listOrganizationsAndUnits();
    }),
    createOrganization: operationalProcedure
      .input(z.object({ code: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(48), name: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "system.configure");
        return createOrganization({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    createOrganizationalUnit: operationalProcedure
      .input(z.object({ organizationId: z.number().int().positive(), parentId: z.number().int().positive().nullable().optional(), type: z.enum(["organizacao", "regional", "unidade", "departamento", "grupo"]), code: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(48), name: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "system.configure");
        return createOrganizationalUnit({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    updateOrganization: operationalProcedure
      .input(z.object({ organizationId: z.number().int().positive(), code: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(48), name: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "system.configure");
        return updateOrganization({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    updateOrganizationalUnit: operationalProcedure
      .input(z.object({ unitId: z.number().int().positive(), parentId: z.number().int().positive().nullable().optional(), type: z.enum(["organizacao", "regional", "unidade", "departamento", "grupo"]), code: z.string().trim().regex(/^[a-z0-9_]+$/).min(2).max(48), name: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "system.configure");
        return updateOrganizationalUnit({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    users: operationalProcedure
      .input(paginationInput.extend({ search: z.string().trim().max(120).optional(), active: z.boolean().optional() }))
      .query(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "users.view");
        const result = await listUsersWithAccess(input);
        return { ...result, rows: result.rows.map(row => ({ ...row, user: publicUser(row.user) })) };
      }),
    myProfilePhoto: operationalProcedure.query(({ ctx }) => getOwnProfilePhoto(ctx.user.id)),
    createUser: operationalProcedure
      .input(z.object({ displayName: z.string().trim().min(3).max(160), email: z.string().trim().email().max(320), username: z.preprocess(value => typeof value === "string" && value.trim() === "" ? undefined : value, z.string().trim().regex(/^[a-zA-Z0-9._-]{3,64}$/).max(64).optional()), password: z.preprocess(value => value === "" ? undefined : value, z.string().min(12).max(256).optional()), employeeId: z.string().trim().max(80).nullable().optional(), institutionalId: z.string().trim().max(80).nullable().optional(), phone: z.string().trim().max(40).nullable().optional(), jobTitle: z.string().trim().max(120).nullable().optional(), operationalRole: roleEnum, active: z.boolean().default(true), teamId: z.number().int().positive().nullable().optional(), roleId: z.number().int().positive(), organizationId: z.number().int().positive().nullable().optional(), organizationalUnitId: z.number().int().positive().nullable().optional(), roleTeamId: z.number().int().positive().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "users.edit");
        if (Boolean(input.username) !== Boolean(input.password)) throw new TRPCError({ code: "BAD_REQUEST", message: "Informe usuário e senha juntos ou deixe ambos em branco para pré-cadastro." });
        return createManualUser({ ...input, username: input.username ? normalizeUsername(input.username) : null, passwordHash: input.password ? await hashLocalPassword(input.password) : null, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    installHomologationProfiles: operationalProcedure
      .mutation(async ({ ctx }) => {
        await assertSuperAdministrator(ctx.user);
        await assertPermission(ctx.user, "roles.create");
        return installHomologationProfiles({ actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    createRole: operationalProcedure
      .input(z.object({ code: z.string().trim().regex(/^[a-z0-9_]+$/).min(3).max(80), name: z.string().trim().min(3).max(160), description: z.string().trim().max(1000).optional(), defaultScope: accessScopeEnum, permissionIds: z.array(z.number().int().positive()).max(100) }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        await assertPermission(ctx.user, "roles.create");
        return createAccessRole({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    updateRole: operationalProcedure
      .input(z.object({ roleId: z.number().int().positive(), name: z.string().trim().min(3).max(160).optional(), description: z.string().trim().max(1000).nullable().optional(), defaultScope: accessScopeEnum.optional(), permissionIds: z.array(z.number().int().positive()).max(100).optional(), active: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        await assertPermission(ctx.user, "roles.edit");
        await updateAccessRole({ ...input, actorUserId: ctx.user.id, expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    assignRole: operationalProcedure
      .input(z.object({ userId: z.number().int().positive(), roleId: z.number().int().positive(), organizationId: z.number().int().positive().nullable().optional(), organizationalUnitId: z.number().int().positive().nullable().optional(), teamId: z.number().int().positive().nullable().optional(), expiresAt: z.date().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        const enabled = administrativeDelegationEnabled();
        await assertPermission(ctx.user, "roles.assign");
        const command = { ...input, actorUserId: ctx.user.id };
        if (enabled) return executeDelegatedMutation(ctx.req, ctx.user.id,
          session => assignUserRoleWithDelegation(command, session));
        return assignUserRole(command, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    setAssignmentActive: operationalProcedure
      .input(z.object({ assignmentId: z.number().int().positive(), active: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        const enabled = administrativeDelegationEnabled();
        await assertPermission(ctx.user, "roles.assign");
        const command = { ...input, actorUserId: ctx.user.id };
        if (enabled) await executeDelegatedMutation(ctx.req, ctx.user.id,
          session => setUserRoleAssignmentActiveFromAuthenticatedSession(command, session));
        else await setUserRoleAssignmentActive(command, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    updateUserProfile: operationalProcedure
      .input(z.object({ userId: z.number().int().positive(), active: z.boolean().optional(), displayName: z.string().trim().max(160).nullable().optional(), employeeId: z.string().trim().max(80).nullable().optional(), institutionalId: z.string().trim().max(80).nullable().optional(), phone: z.string().trim().max(40).nullable().optional(), jobTitle: z.string().trim().max(120).nullable().optional(), mfaEnabled: z.boolean().optional(), accessExpiresAt: z.date().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, input.active === false ? "users.disable" : "users.edit");
        await updateUserProfileAccess({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
        return { success: true };
      }),
    setLocalCredentials: operationalProcedure
      .input(z.object({ userId: z.number().int().positive(), username: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,64}$/), password: z.string().min(12).max(256) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "users.edit");
        return setUserLocalCredentials({ userId: input.userId, username: normalizeUsername(input.username), passwordHash: await hashLocalPassword(input.password), actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    uploadUserProfilePhoto: operationalProcedure
      .input(z.object({ userId: z.number().int().positive(), fileName: z.string().trim().min(1).max(255), contentType: z.enum(["image/jpeg", "image/png", "image/webp"]), dataBase64: z.string().max(3_000_000) }))
      .mutation(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "users.edit");
        return uploadUserProfilePhoto({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
  }),
  gis: router({
    route: operationalProcedure
      .input(z.object({
        origin: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
        destination: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
        waypoints: z.array(z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })).max(8).optional(),
        profile: z.enum(["car", "bike", "foot"]).default("car"),
      }))
      .query(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "occurrences.view");
        const provider = new OsrmRouteProvider();
        return provider.calculateRoute(input);
      }),
    rankCandidates: operationalProcedure
      .input(z.object({
        incident: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
        candidates: z.array(z.object({
          teamId: z.number().int().positive(),
          code: z.string().trim().min(1).max(32),
          name: z.string().trim().min(1).max(160),
          status: z.string().trim().min(1).max(64),
          position: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
        })).max(50),
        maxRouteCandidates: z.number().int().min(1).max(10).default(3),
      }))
      .query(async ({ ctx, input }) => {
        await assertPermission(ctx.user, "occurrences.view");
        for (const candidate of input.candidates) {
          await assertTeamScope(ctx.user, candidate.teamId, "teams.view");
        }
        return rankTeamCandidates(input.incident, input.candidates, new OsrmRouteProvider(), input.maxRouteCandidates);
      }),
  }),
  settings: router({
    operationalMap: operationalProcedure.query(() => getOperationalMapSettings()),
    generalMap: operationalProcedure.query(async ({ ctx }) => {
      await assertSuperAdministrator(ctx.user);
      return getOperationalMapSettings();
    }),
    futureEntries: operationalProcedure.query(async ({ ctx }) => {
      await assertSuperAdministrator(ctx.user);
      return listFutureGeneralSettingEntries();
    }),
    evidenceRecovery: operationalProcedure
      .input(z.object({
        page: z.number().int().min(1).max(10000).default(1),
        pageSize: z.number().int().min(1).max(100).default(25),
        state: z.enum(["all", "cleanup_required", "stale_reserved", "missing_reference"]).default("all"),
      }))
      .query(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        return listEvidenceReconciliationCandidates(input);
      }),
    profilePhotoRecovery: operationalProcedure
      .input(z.object({ page: z.number().int().min(1).max(10000).default(1),
        pageSize: z.number().int().min(1).max(100).default(25) }))
      .query(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        return listProfilePhotoReconciliationCandidates(input);
      }),
    evidenceIntegrityReview: operationalProcedure
      .input(z.object({afterId:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
        pageSize:z.number().int().min(1).max(50).default(25)}))
      .query(async ({ctx,input})=>{
        await assertSuperAdministrator(ctx.user);
        return listEvidenceIntegrityReview(input);
      }),
    resetPreview: operationalProcedure.input(z.object({ scope: z.enum(["operational", "total"]).default("operational") })).query(async ({ ctx, input }) => {
      await assertSuperAdministrator(ctx.user);
      return getSolutionResetPreview({ ...input, actorUserId: ctx.user.id });
    }),
    updateGeneralMap: operationalProcedure
      .input(z.object({ centerLatitude: z.number().min(-90).max(90), centerLongitude: z.number().min(-180).max(180), defaultZoom: z.number().int().min(8).max(20), mapType: z.enum(["roadmap", "satellite", "terrain", "hybrid"]), trafficEnabled: z.boolean(), autoFitEnabled: z.boolean(), fallbackMode: z.enum(["automatic", "openstreetmap", "google_only"]) }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        return updateGeneralMapSettings({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
    resetOperationalData: operationalProcedure
      .input(z.object({ scope: z.enum(["operational", "total"]), confirmation: z.string().trim().max(80), reason: z.string().trim().min(10).max(1000) }))
      .mutation(async ({ ctx, input }) => {
        await assertSuperAdministrator(ctx.user);
        return resetSolutionOperationalData({ ...input, actorUserId: ctx.user.id }, { expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }, session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id) });
      }),
  }),
});

export type AppRouter = typeof appRouter;
