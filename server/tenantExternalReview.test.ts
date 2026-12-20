import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmExternalIncidentReviewForTenant } from "./tenantExternalReview";
import type { GlobalUserAdministrationAuthorization } from "./db";

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
// Deliberately expose no getDb: the facade cannot attach tenant scope in
// a separate transaction after approval.
vi.mock("./db", () => ({ confirmExternalIncidentReview: confirm }));

const request = { tenantId: 11, reviewId: 3, actorUserId: 7 };
const authorization: GlobalUserAdministrationAuthorization = {
  session: { userId: 7, jti: "synthetic-review-session", expiresAt: new Date("2030-01-01T00:00:00Z") },
  expectedActor: { role: "user", operationalRole: "agente", teamId: 5 },
};

describe("external review tenant facade", () => {
  beforeEach(() => { confirm.mockReset(); });

  it("delegates scope and current authorization to the atomic approval operation", async () => {
    const committed = { reviewId: 3, incident: { id: 42 } };
    confirm.mockResolvedValueOnce(committed);
    await expect(confirmExternalIncidentReviewForTenant(request, authorization)).resolves.toBe(committed);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith({ reviewId: 3, actorUserId: 7, organizationId: 11 }, authorization);
  });

  it("propagates a rejected transaction without a second write", async () => {
    const denied = new Error("synthetic authorization denial");
    confirm.mockRejectedValueOnce(denied);
    await expect(confirmExternalIncidentReviewForTenant(request, authorization)).rejects.toBe(denied);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
