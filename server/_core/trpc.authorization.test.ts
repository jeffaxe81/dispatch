import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./context";
import { TRPCError } from "@trpc/server";

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), gate: vi.fn() }));
vi.mock("../../shared/homologationProfiles", () => ({ currentHomologationRuntimeEnabled: mocks.enabled }));
vi.mock("../qaAccessGate", () => ({ assertHomologationRouteAccess: mocks.gate }));
import { router, adminProcedure, protectedProcedure } from "./trpc";

const handler = vi.fn(() => "ok");
const routes = router({ admin: adminProcedure.query(handler), member: protectedProcedure.query(handler) });
function caller(role: string | null) {
  return routes.createCaller({ user: role === null ? null : { id: 7, role }, req: {}, res: {} } as TrpcContext);
}
describe("tRPC authorization boundaries", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.enabled.mockReturnValue(true); mocks.gate.mockResolvedValue(undefined); handler.mockReturnValue("ok"); });
  it.each([null, "user"])("rejects non-admin %s before gate or handler", async role => {
    await expect(caller(role).admin()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
  it("checks administrative route before handler", async () => {
    await expect(caller("admin").admin()).resolves.toBe("ok");
    expect(mocks.gate).toHaveBeenCalledWith(7, "admin");
    expect(mocks.gate.mock.invocationCallOrder[0]).toBeLessThan(handler.mock.invocationCallOrder[0]);
  });
  it("blocks admin when gate denies", async () => {
    mocks.gate.mockRejectedValueOnce(new TRPCError({ code: "FORBIDDEN" }));
    await expect(caller("admin").admin()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(handler).not.toHaveBeenCalled();
  });
  it("fails closed on gate error", async () => {
    mocks.gate.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(caller("admin").admin()).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(handler).not.toHaveBeenCalled();
  });
  it("preserves legacy admin access outside homologation", async () => {
    mocks.enabled.mockReturnValue(false);
    await expect(caller("admin").admin()).resolves.toBe("ok");
    expect(mocks.gate).not.toHaveBeenCalled();
  });
  it("rejects unauthenticated protected calls", async () => {
    await expect(caller(null).member()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(handler).not.toHaveBeenCalled();
  });
  it("checks protected route for authenticated member", async () => {
    await expect(caller("user").member()).resolves.toBe("ok");
    expect(mocks.gate).toHaveBeenCalledWith(7, "member");
  });
});
