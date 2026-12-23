import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  assertSuperAdministrator: vi.fn(),
  listEvidenceReconciliationCandidates: vi.fn(),
  listEvidenceIntegrityReview: vi.fn(),
}));

vi.mock("./accessControl", async importOriginal => ({
  ...(await importOriginal<typeof import("./accessControl")>()),
  assertSuperAdministrator: mocks.assertSuperAdministrator,
}));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  listEvidenceReconciliationCandidates: mocks.listEvidenceReconciliationCandidates,
  listEvidenceIntegrityReview: mocks.listEvidenceIntegrityReview,
}));

import { appRouter } from "./routers";

function actor(): TrpcContext {
  return {
    user: {
      id: 91, openId: "reconciliation-admin", role: "admin",
      operationalRole: "administrador", teamId: null, active: true,
      loginMethod: "test", name: "Reconciliation", email: null,
      createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    },
    req: { headers: {}, protocol: "https" } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("Super Administrator evidence recovery listing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertSuperAdministrator.mockResolvedValue(undefined);
    mocks.listEvidenceReconciliationCandidates.mockResolvedValue({
      rows: [{
        attemptId: "06c24ffc-b9e8-4189-a44a-1f29469a6a65",
        incidentId: 33, actorUserId: 91, teamId: 1,
        state: "cleanup_required", hasEvidenceReference: false,
        incidentExists: false, reason: "cleanup_pending_review",
      }],
      total: 1, page: 1, pageSize: 25, staleAfterMinutes: 15,
    });
  });

  it("enforces Super Administrator access before a bounded read-only query", async () => {
    const result = await appRouter.createCaller(actor()).settings.evidenceRecovery({});
    expect(mocks.assertSuperAdministrator).toHaveBeenCalledTimes(1);
    expect(mocks.listEvidenceReconciliationCandidates).toHaveBeenCalledWith({
      page: 1, pageSize: 25, state: "all",
    });
    expect(result.total).toBe(1);
    expect(result.rows[0]).not.toHaveProperty("storageKey");
  });

  it("forwards a server-side recovery filter across all pages", async () => {
    await appRouter.createCaller(actor()).settings.evidenceRecovery({
      page: 2, pageSize: 10, state: "stale_reserved",
    });
    expect(mocks.listEvidenceReconciliationCandidates).toHaveBeenCalledWith({
      page: 2, pageSize: 10, state: "stale_reserved",
    });
  });

  it("rejects unsupported filters without executing the database query", async () => {
    await expect(appRouter.createCaller(actor()).settings.evidenceRecovery({
      page: 1, pageSize: 10, state: "delete_now" as "all",
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.listEvidenceReconciliationCandidates).not.toHaveBeenCalled();
  });

  it("denies access when Super Administrator check fails, without querying data", async () => {
    mocks.assertSuperAdministrator.mockRejectedValue(
      new TRPCError({ code: "FORBIDDEN", message: "Super Administrator required" }),
    );
    await expect(appRouter.createCaller(actor()).settings.evidenceRecovery({}))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.listEvidenceReconciliationCandidates).not.toHaveBeenCalled();
  });

  it("rejects unbounded pages before reading the database", async () => {
    await expect(appRouter.createCaller(actor()).settings.evidenceRecovery({
      page: 1, pageSize: 101,
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.listEvidenceReconciliationCandidates).not.toHaveBeenCalled();
  });
});

describe("historical integrity review RBAC",()=>{
  beforeEach(()=>{vi.clearAllMocks();mocks.assertSuperAdministrator.mockResolvedValue(undefined);
    mocks.listEvidenceIntegrityReview.mockResolvedValue({rows:[{id:1,incidentId:3,reason:"legacy_digest_unavailable",requiresManualReview:true}],nextAfterId:null,metadataOnly:true});});
  it("allows only a bounded and redacted administrator review",async()=>{
    const result=await appRouter.createCaller(actor()).settings.evidenceIntegrityReview({afterId:3,pageSize:10});
    expect(mocks.assertSuperAdministrator).toHaveBeenCalledTimes(1);
    expect(mocks.listEvidenceIntegrityReview).toHaveBeenCalledWith({afterId:3,pageSize:10});
    expect(result.rows[0]).not.toHaveProperty("digest");
    expect(result.rows[0]).not.toHaveProperty("storageKey");
  });
  it("rejects forbidden access and oversized scans",async()=>{
    mocks.assertSuperAdministrator.mockRejectedValue(new TRPCError({code:"FORBIDDEN"}));
    await expect(appRouter.createCaller(actor()).settings.evidenceIntegrityReview({})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(appRouter.createCaller(actor()).settings.evidenceIntegrityReview({pageSize:51})).rejects.toMatchObject({code:"BAD_REQUEST"});
    expect(mocks.listEvidenceIntegrityReview).not.toHaveBeenCalled();
  });
});
