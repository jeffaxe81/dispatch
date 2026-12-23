import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  authorizeInventoryBoundary: vi.fn(),
  requireOperationalSessionIdentity: vi.fn(),
  assertOrganizationPermission: vi.fn(),
  assertTeamScope: vi.fn(),
  requireActiveTenant: vi.fn(),
  getIncidentByCodeForTenant: vi.fn(),
  search: vi.fn(),
  getById: vi.fn(),
  getLocation: vi.fn(),
  linkDispatchReference: vi.fn(),
}));

vi.mock("./assetInventoryAuthorization", () => ({ authorizeInventoryBoundary: mocks.authorizeInventoryBoundary }));
vi.mock("./localAuth", () => ({ requireOperationalSessionIdentity: mocks.requireOperationalSessionIdentity }));
vi.mock("./accessControl", () => ({
  getAccessSnapshot: async () => ({ hasHistoricQaRole: false }),
  assertOrganizationPermission: mocks.assertOrganizationPermission,
  assertTeamScope: mocks.assertTeamScope,
}));
vi.mock("./tenantOperational", () => ({
  requireActiveTenant: mocks.requireActiveTenant,
  getIncidentByCodeForTenant: mocks.getIncidentByCodeForTenant,
}));
vi.mock("./_core/env", () => ({
  ENV: { assetInventoryBaseUrl: "https://inventory.example.invalid", assetInventoryWebUrl: "", assetInventoryTenantId: "fallback-tenant", assetInventoryClientsJson: JSON.stringify([{ tenantId: "22", token: "A".repeat(43) }]) },
}));
vi.mock("./assetInventoryClient", () => ({
  createAssetInventoryClient: () => ({
    search: mocks.search, getById: mocks.getById,
    getLocation: mocks.getLocation, linkDispatchReference: mocks.linkDispatchReference,
  }),
}));

import { assetInventoryRouter } from "./assetInventoryRouter";

function caller(role: "operador" | "supervisor" | "agente" = "operador", selected = "22") {
  return assetInventoryRouter.createCaller({
    user: { id: 94, role: "user", operationalRole: role, teamId: 7, active: true, openId: "inventory-test" } as TrpcContext["user"],
    req: { headers: { "x-organization-id": selected, "x-correlation-id": "test-inventory-123" } } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  });
}
const forbidden = () => new TRPCError({ code: "FORBIDDEN" });

describe("Inventory router tenant and occurrence authorization", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireOperationalSessionIdentity.mockResolvedValue({ userId: 94, jti: "a".repeat(64), expiresAt: new Date("2099-01-01") });
    mocks.authorizeInventoryBoundary.mockImplementation(async input => input.referenceId);
    mocks.requireActiveTenant.mockResolvedValue(22);
    mocks.assertOrganizationPermission.mockResolvedValue(undefined);
    mocks.assertTeamScope.mockResolvedValue(undefined);
    mocks.getIncidentByCodeForTenant.mockResolvedValue({
      code: "OCC-22", assignedTeamId: null, createdByUserId: 94, status: "triagem",
    });
    mocks.search.mockResolvedValue({ items: [], total: 0 });
    mocks.getById.mockResolvedValue({ id: "asset-1" });
    mocks.getLocation.mockResolvedValue({ tenantId: "22", assetId: "asset-1", latitude: 1, longitude: 2 });
    mocks.linkDispatchReference.mockResolvedValue({ id: "link-1" });
  });

  it("uses the validated selected tenant rather than the configured fallback", async () => {
    await caller().search({ query: "fixture" });
    expect(mocks.requireActiveTenant).toHaveBeenCalledWith(expect.objectContaining({ id: 94 }), expect.objectContaining({ headers: expect.objectContaining({ "x-organization-id": "22" }) }));
    expect(mocks.assertOrganizationPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 94 }), "occurrences.view", 22);
    expect(mocks.search).toHaveBeenCalledWith({ tenantId: "22", userId: "94", correlationId: "test-inventory-123" }, { query: "fixture", page: 1, pageSize: 10 });
  });

  it("enables only organizations configured with a service credential and never returns the token", async () => {
    await expect(caller().config()).resolves.toEqual({ enabled: true, webUrl: "" });
    mocks.requireActiveTenant.mockResolvedValue(23);
    await expect(caller("operador", "23").config()).resolves.toEqual({ enabled: false, webUrl: "" });
    await expect(caller("operador", "23").search({ query: "fixture" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("never uses the environment fallback when no tenant is authorized", async () => {
    mocks.requireActiveTenant.mockRejectedValue(forbidden());
    await expect(caller().search({ query: "fixture" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("does not forward config, search, detail or link for wrong-tenant or narrower read grants", async () => {
    mocks.assertOrganizationPermission.mockRejectedValue(forbidden());
    const api = caller();
    await expect(api.config()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.search({ query: "fixture" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.detail({ assetId: "asset-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.getById).not.toHaveBeenCalled();
    expect(mocks.getLocation).not.toHaveBeenCalled();
    expect(mocks.getIncidentByCodeForTenant).not.toHaveBeenCalled();
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("rejects an absent or other-tenant incident before the remote write", async () => {
    mocks.getIncidentByCodeForTenant.mockResolvedValue(undefined);
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-OTHER" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.getIncidentByCodeForTenant).toHaveBeenCalledWith(22, "OCC-OTHER");
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("rejects a read-only actor lacking write permission", async () => {
    mocks.assertOrganizationPermission.mockImplementation(async (_actor, permission) => {
      if (permission === "occurrences.edit") throw forbidden();
    });
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("blocks an operator linking another user's occurrence", async () => {
    mocks.getIncidentByCodeForTenant.mockResolvedValue({ code: "OCC-22", assignedTeamId: null, createdByUserId: 95, status: "triagem" });
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("checks the actual assigned team for a supervisor before the remote write", async () => {
    mocks.getIncidentByCodeForTenant.mockResolvedValue({ code: "OCC-22", assignedTeamId: 8, createdByUserId: 95, status: "despachada" });
    mocks.assertTeamScope.mockRejectedValue(forbidden());
    await expect(caller("supervisor").linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.assertTeamScope).toHaveBeenCalledWith(expect.objectContaining({ id: 94 }), 8, "occurrences.assign", 22);
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("retains the persisted reference for an authorized operator and rejects agents", async () => {
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "occ-22" })).resolves.toEqual({ id: "link-1" });
    expect(mocks.linkDispatchReference).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "22" }), "asset-1", {
      referenceType: "occurrence", referenceId: "OCC-22", idempotencyKey: "22:occurrence:OCC-22",
    });
    await expect(caller("agente").linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.linkDispatchReference).toHaveBeenCalledTimes(1);
  });
  it("discards search results when a session is revoked during remote I/O", async () => {
    mocks.search.mockImplementation(async () => {
      mocks.authorizeInventoryBoundary.mockRejectedValue(new TRPCError({ code: "UNAUTHORIZED" }));
      return { items: [{ id: "private-data" }] };
    });
    await expect(caller().search({ query: "fixture" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.search).toHaveBeenCalledTimes(1);
    expect(mocks.authorizeInventoryBoundary).toHaveBeenCalledTimes(2);
  });

  it("does not request location after the detail request loses authorization", async () => {
    mocks.getById.mockImplementation(async () => {
      mocks.authorizeInventoryBoundary.mockRejectedValue(forbidden());
      return { id: "asset-1" };
    });
    await expect(caller().detail({ assetId: "asset-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getLocation).not.toHaveBeenCalled();
  });

  it("discards both detail and location if authorization is lost during the second GET", async () => {
    mocks.getLocation.mockImplementation(async () => {
      mocks.authorizeInventoryBoundary.mockRejectedValue(forbidden());
      return { assetId: "asset-1", latitude: 1, longitude: 2 };
    });
    await expect(caller().detail({ assetId: "asset-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getLocation).toHaveBeenCalledTimes(1);
    expect(mocks.authorizeInventoryBoundary).toHaveBeenCalledTimes(3);
  });

  it("does not issue a POST if the live occurrence or write grant changes after preliminary authorization", async () => {
    mocks.authorizeInventoryBoundary.mockRejectedValue(forbidden());
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getIncidentByCodeForTenant).toHaveBeenCalledTimes(1);
    expect(mocks.authorizeInventoryBoundary).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 22, route: "linkOccurrence", referenceId: "OCC-22",
    }));
    expect(mocks.linkDispatchReference).not.toHaveBeenCalled();
  });

  it("does not replay a remote POST if authorization is lost while awaiting its response", async () => {
    mocks.linkDispatchReference.mockImplementation(async () => {
      mocks.authorizeInventoryBoundary.mockRejectedValue(forbidden());
      return { id: "already-committed" };
    });
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.linkDispatchReference).toHaveBeenCalledTimes(1);
  });

  it("preserves the positive detail path and rejects a missing session before remote I/O", async () => {
    await expect(caller().detail({ assetId: "asset-1" })).resolves.toMatchObject({ id: "asset-1", latitude: 1, longitude: 2 });
    mocks.requireOperationalSessionIdentity.mockRejectedValue(new Error("invalid session"));
    await expect(caller().search({ query: "fixture" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("does not swallow an invalid location response as a missing location", async () => {
    mocks.getLocation.mockRejectedValue({ code: "asset_inventory.invalid_response", status: 502, retryable: false, message: "private fixture" });
    await expect(caller().detail({ assetId: "asset-1" })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE", message: "Resposta inválida do Inventário.",
    });
  });

  it("reports an invalid remote write acknowledgement without replaying the command", async () => {
    mocks.linkDispatchReference.mockRejectedValue({ code: "asset_inventory.invalid_response", status: 502, retryable: false });
    await expect(caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE", message: "Resposta inválida do Inventário.",
    });
    expect(mocks.linkDispatchReference).toHaveBeenCalledTimes(1);
  });

  it("preserves the existing key for links to different assets in the same occurrence", async () => {
    await caller().linkOccurrence({ assetId: "asset-1", incidentReference: "OCC-22" });
    await caller().linkOccurrence({ assetId: "asset-2", incidentReference: "OCC-22" });
    for (const assetId of ["asset-1", "asset-2"]) {
      expect(mocks.linkDispatchReference).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "22" }), assetId, {
        referenceType: "occurrence", referenceId: "OCC-22", idempotencyKey: "22:occurrence:OCC-22",
      });
    }
  });
});
