import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";

const source=(path:string)=>readFileSync(path,"utf8");

describe("AXE Dispatch — six-front incremental integration regression",()=>{
  it("uses literal LIKE in both tenant-aware and legacy search, while retaining SQL scope",()=>{
    const tenant=source("server/tenantOperational.ts");
    const legacy=source("server/dbLegacy.ts");
    const tenantStart=tenant.indexOf("export async function listIncidentsForTenant(");
    const filters=tenant.slice(tenant.indexOf("function incidentTenantListFilters("),tenantStart);
    const segment=tenant.slice(tenantStart,tenant.indexOf("type TenantIncidentRow",tenantStart));
    const snapshot=tenant.slice(tenant.indexOf("export async function listIncidentSnapshotForAgent("),tenant.indexOf("export async function getIncidentForTenant("));
    expect(filters).toContain("incidentLiteralSearchPattern(input.search)");
    expect(filters).toContain("ESCAPE '!'");
    expect(filters).toContain("eq(incidentTenantScopes.organizationId, tenantId)");
    expect(filters).toContain("return and(...filters)");
    expect(segment).toContain("const where = incidentTenantListFilters(tenantId, input)");
    expect(segment).toContain(".where(where)");
    expect(segment).toContain(".limit(input.pageSize)");
    expect(segment).toContain("count()");
    expect(snapshot).toContain("const where = incidentTenantListFilters(tenantId, input)");
    expect(snapshot).toContain(".innerJoin(teams, teamScope).where(where)");
    expect(snapshot).toContain(".where(and(where, inArray(incidents.id, [...ids])))");
    const legacySegment=legacy.slice(legacy.indexOf("export async function listIncidents("),
      legacy.indexOf("export async function getIncidentById("));
    expect(legacySegment).toContain("incidentLiteralSearchPattern(input.search)");
    expect(legacySegment).toContain("ESCAPE '!'");
  });

  it("checks server GPS freshness before database location write",()=>{
    const router=source("server/tenantAwareAppRouter.ts");
    const loc=router.slice(router.indexOf("    recordLocation: operationalProcedure"),
      router.indexOf("  vehicles: router("));
    const auth=loc.indexOf("assertOwnTeam(ctx.user, input.teamId)");
    const sample=loc.indexOf("assertRecentTeamLocation(input.capturedAt)");
    const write=loc.indexOf("await recordTeamLocation({");
    const writeCall=loc.slice(write,loc.indexOf("return { success: true }",write));
    expect(writeCall).toContain("...input, userId: ctx.user.id, expectedTenantId: tenantId");
    expect(writeCall).toContain("expectedActor: { role: ctx.user.role, operationalRole: ctx.user.operationalRole, teamId: ctx.user.teamId }");
    expect(writeCall).toContain("session: await requireOperationalSessionIdentity(ctx.req, ctx.user.id)");
    expect(auth).toBeGreaterThan(0);
    expect(sample).toBeGreaterThan(auth);
    expect(write).toBeGreaterThan(sample);
  });
});
