import { describe, expect, it } from "vitest";
import { classifyRoleScope, type ScopeInventoryRow } from "./roleScopeInventory";

const valid: ScopeInventoryRow = {
  defaultScope: "equipe", organizationId: 10, organizationalUnitId: 20, teamId: 7,
  organizationExists: true, unit: { organizationId: 10 },
  team: { organizationId: 10, organizationalUnitId: 20 },
};

describe("S03a — classificação estrutural de vínculos", () => {
  it("preserva vínculos compostos e equipe sem organização explícita", () => {
    expect(classifyRoleScope(valid)).toBe("consistent");
    expect(classifyRoleScope({ ...valid, organizationId: null, organizationalUnitId: null,
      organizationExists: false, unit: null })).toBe("consistent");
  });
  it("classifica inconsistências sem inferir permissões", () => {
    expect(classifyRoleScope({ ...valid, defaultScope: null })).toBe("missing_role");
    expect(classifyRoleScope({ ...valid, defaultScope: "global" })).toBe("invalid_scope");
    expect(classifyRoleScope({ ...valid, organizationExists: false })).toBe("missing_organization");
    expect(classifyRoleScope({ ...valid, unit: null })).toBe("missing_unit");
    expect(classifyRoleScope({ ...valid, unit: { organizationId: 11 } })).toBe("unit_organization_mismatch");
    expect(classifyRoleScope({ ...valid, team: null })).toBe("missing_team");
    expect(classifyRoleScope({ ...valid, team: { organizationId: 11, organizationalUnitId: 20 } })).toBe("team_organization_mismatch");
    expect(classifyRoleScope({ ...valid, team: { organizationId: 10, organizationalUnitId: 21 } })).toBe("team_unit_mismatch");
  });
});
