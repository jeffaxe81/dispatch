import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { t } from "../client/src/lib/i18n/ptBR";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), "utf8") : "";

const rootRouter = read("server/rootRouter.ts");
const typedTenantRouter = read("server/typedTenantAwareAppRouter.ts");
const tenantRouter = read("server/tenantAwareAppRouter.ts");
const dispatchRouter = read("server/dispatchRouter.ts");
const dispatchRuntime = read("server/dispatchRuntime.ts");
const formsRuntime = read("server/forms/formsRuntimeContext.ts");
const tenantOperational = read("server/tenantOperational.ts");
const routers = read("server/routers.ts");
const dbLegacy = read("server/dbLegacy.ts");
const tenantExternalReview = read("server/tenantExternalReview.ts");
const tenantSchema = read("drizzle/tenantScopeSchema.ts");
const tenantMigration = read("drizzle/0008_multi_tenant_operational_scope.sql");
const clientMain = read("client/src/main.tsx");
const tenantShell = read("client/src/components/TenantBoundaryShell.tsx");

describe("fronteira multi-tenant do núcleo operacional", () => {
  it("possui camada explícita de escopo para ocorrências e viaturas", () => {
    expect(tenantSchema).toContain("incidentTenantScopes");
    expect(tenantSchema).toContain("vehicleTenantScopes");
    expect(tenantOperational).toContain("listIncidentsForTenant");
    expect(tenantOperational).toContain("getIncidentForTenant");
    expect(tenantOperational).toContain("listVehiclesForTenant");
    expect(tenantOperational).toContain("assertVehicleTenant");
  });

  it("ativa o router tenant-aware no root e protege os fluxos operacionais", () => {
    expect(rootRouter).toContain("typedTenantAwareAppRouter");
    expect(typedTenantRouter).toContain("runtimeTenantAwareAppRouter");
    expect(tenantRouter).toContain("requireActiveTenant");
    expect(tenantRouter).toContain("getDashboardDataForTenant");
    expect(tenantRouter).toContain("listIncidentsForTenant");
    expect(tenantRouter).toContain("listTeamsForTenant");
    expect(tenantRouter).toContain("listVehiclesForTenant");
    expect(dispatchRouter).toContain("resolveActiveTenant");
    expect(dispatchRouter).toContain("assertTeamTenant");
    expect(dispatchRuntime).toContain("requireActiveTenant");
    expect(dispatchRuntime).toContain("assertTeamTenant");
    expect(formsRuntime).toContain("getIncidentForTenant");
    expect(formsRuntime).toContain("x-organization-id");
  });

  it("vincula ocorrências confirmadas por integração à empresa ativa", () => {
    const route = routers.slice(routers.indexOf("externalReviews: router("), routers.indexOf("connections: router("));
    const persistence = dbLegacy.slice(dbLegacy.indexOf("export async function confirmExternalIncidentReview("), dbLegacy.indexOf("export async function recordAlrtIngressTestAttempt("));
    expect(typedTenantRouter).toContain("= runtimeTenantAwareAppRouter as unknown as");
    expect(typedTenantRouter).not.toContain("confirmExternalIncidentReviewForTenant");
    expect(route).toContain("requireActiveTenant(ctx.user, ctx.req)");
    expect(route).toContain('assertOrganizationPermission(ctx.user, "occurrences.create", organizationId)');
    expect(route).toContain("requireOperationalSessionIdentity(ctx.req, ctx.user.id)");
    expect(persistence).toContain("db.transaction(async tx");
    expect(persistence).toContain("scope.organizationId !== input.organizationId");
    expect(persistence).toContain("tx.insert(incidentTenantScopes).values({ incidentId: incident.id, organizationId: input.organizationId })");
    expect(tenantExternalReview).toContain("organizationId: input.tenantId");
    expect(tenantExternalReview).not.toContain("getDb");
  });

  it("faz backfill apenas quando a organização pode ser determinada", () => {
    expect(tenantMigration).toContain("incident_tenant_scopes");
    expect(tenantMigration).toContain("vehicle_tenant_scopes");
    expect(tenantMigration).toMatch(/JOIN\s+`?teams`?/i);
    expect(tenantMigration).toMatch(/organization_id`?\s+IS\s+NOT\s+NULL/i);
    expect(tenantMigration).not.toMatch(/COALESCE\s*\([^)]*organization_id[^)]*,\s*1\s*\)/i);
  });

  it("oferece bootstrap seguro da primeira organização sem liberar usuários sem escopo", () => {
    expect(dbLegacy).toContain("export async function hasAnyOrganization");
    expect(routers).toContain("bootstrapState");
    expect(routers).toContain("initializeOrganization");
    expect(routers).toContain("assertSuperAdministrator(ctx.user)");
    expect(routers).toContain('code: "CONFLICT"');
    expect(tenantShell).toContain('t("tenant.bootstrap.kicker")');
    expect(t("tenant.bootstrap.kicker")).toBe("Configuração inicial");
    expect(tenantShell).toContain("access.initializeOrganization");
    expect(tenantShell).toContain("bootstrapState.data?.canInitialize");
    expect(tenantShell).toContain('t("tenant.unauthorized.title")');
    expect(t("tenant.unauthorized.title")).toBe("Nenhuma empresa autorizada");
  });

  it("envia a empresa ativa em todas as chamadas e oferece seleção no portal", () => {
    expect(clientMain).toContain("x-organization-id");
    expect(clientMain).toContain("dispatch.activeOrganizationId");
    expect(clientMain).toContain("TenantBoundaryShell");
    expect(tenantShell).toContain("dispatch.activeOrganizationId");
    expect(tenantShell).toContain('t("tenant.select.title")');
    expect(tenantShell).toContain('t("tenant.select.active")');
    expect(t("tenant.select.title")).toBe("Selecione a empresa ativa");
    expect(t("tenant.select.active")).toBe("Empresa ativa");
  });
});
