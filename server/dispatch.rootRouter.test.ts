import { describe, expect, it } from "vitest";
import { rootRouter } from "./rootRouter";
import { appRouter } from "./routers";
import { tenantAwareAppRouter } from "./tenantAwareAppRouter";
import { typedTenantAwareAppRouter } from "./typedTenantAwareAppRouter";

describe("application root router with D-007C", () => {
  it("registra dispatch.rankEligibleCandidates sem remover GIS e jornadas existentes", () => {
    const procedures = rootRouter._def.procedures;

    expect(procedures["dispatch.rankEligibleCandidates"]).toBeDefined();
    expect(procedures["gis.rankCandidates"]).toBeDefined();
    expect(procedures["workShifts.current"]).toBeDefined();
    expect(procedures["workShiftSchedules.list"]).toBeDefined();
  });
  it("mantém o procedimento canônico de aprovação ALRT, sem override de autorização", () => {
    expect(typedTenantAwareAppRouter).toBe(tenantAwareAppRouter);
    expect(rootRouter._def.procedures["integrations.externalReviews.confirm"]).toBe(
      appRouter._def.procedures["integrations.externalReviews.confirm"],
    );
    expect(rootRouter._def.procedures["tenant.selection"]).toBeDefined();
  });
});
