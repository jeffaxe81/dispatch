import { describe, expect, it } from "vitest";
import { classifyOperationalScope, type OperationalScopeRow } from "./operationalScopeInventory";

const valid: OperationalScopeRow = {
  organizationId: 10, matchedOrganization: 10,
  teamId: 7, matchedTeam: 7, teamOrganization: 10,
  vehicleId: 8, matchedVehicle: 8, vehicleOrganization: 10,
};

describe("S03b — inventário estrutural operacional", () => {
  it("aceita recursos mapeados, inclusive sem equipe ou viatura atribuída", () => {
    expect(classifyOperationalScope(valid)).toBe("consistent");
    expect(classifyOperationalScope({
      ...valid, teamId: null, matchedTeam: null, teamOrganization: null,
      vehicleId: null, matchedVehicle: null, vehicleOrganization: null,
    })).toBe("consistent");
  });
  it("classifica ausência de mapeamento ou de organização", () => {
    expect(classifyOperationalScope({ ...valid, organizationId: null })).toBe("missing_tenant_scope");
    expect(classifyOperationalScope({ ...valid, matchedOrganization: null })).toBe("missing_organization");
  });
  it("classifica inconsistências de equipe", () => {
    expect(classifyOperationalScope({ ...valid, matchedTeam: null })).toBe("missing_team");
    expect(classifyOperationalScope({ ...valid, teamOrganization: null })).toBe("team_without_organization");
    expect(classifyOperationalScope({ ...valid, teamOrganization: 11 })).toBe("team_organization_mismatch");
  });
  it("classifica inconsistências de viatura sem inferir propriedade", () => {
    expect(classifyOperationalScope({ ...valid, matchedVehicle: null })).toBe("missing_vehicle");
    expect(classifyOperationalScope({ ...valid, vehicleOrganization: null })).toBe("vehicle_without_tenant_scope");
    expect(classifyOperationalScope({ ...valid, vehicleOrganization: 11 })).toBe("vehicle_organization_mismatch");
  });
});
