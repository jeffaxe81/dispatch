import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";
import { users } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { workShiftPendingItems } from "../drizzle/workShiftSchema";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireOperationalSessionIdentity: vi.fn(async () => ({ userId: 42, jti: "a".repeat(64), expiresAt: new Date("2099-01-01T00:00:00Z") })),
  requireActiveTenant: vi.fn(async () => 7),
  resolveWorkShiftOperationsViewScope: vi.fn(async () => ({ tenantId: 7, teamId: 3 })),
  resolveWorkShiftOperationsManageScope: vi.fn(async () => ({ tenantId: 7, teamId: 3 })),
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./localAuth", async importOriginal => ({
  ...(await importOriginal<typeof import("./localAuth")>()),
  requireOperationalSessionIdentity: mocks.requireOperationalSessionIdentity,
}));
vi.mock("./tenantOperational", async importOriginal => ({
  ...(await importOriginal<typeof import("./tenantOperational")>()),
  requireActiveTenant: mocks.requireActiveTenant,
}));
vi.mock("./workShiftOperationsAccess", () => ({
  resolveWorkShiftOperationsViewScope: mocks.resolveWorkShiftOperationsViewScope,
  resolveWorkShiftOperationsManageScope: mocks.resolveWorkShiftOperationsManageScope,
}));

import { createWorkShiftOperationsRouter } from "./workShiftOperationsRouter";
import { workShiftOperationsRouterDependencies } from "./workShiftOperationsRuntime";

const dialect = new MySqlDialect();
const toParams = (condition: SQL) => dialect.sqlToQuery(condition).params;
const initial = {
  id: 11, tenantId: 7, teamId: 3, version: 4, status: "open",
  responsibleUserId: null, resolvedByUserId: null, resolvedAt: null, justification: null,
};
function context(): TrpcContext {
  return {
    user: {
      id: 42, openId: "ops-test", name: "Supervisor", email: "ops@test.local",
      loginMethod: "test", role: "user", operationalRole: "supervisor",
      teamId: 3, active: true, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    },
    req: { headers: { "x-organization-id": "7" }, protocol: "https" } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

function setup(options: { teamId?: number; tenantId?: number; currentVersion?: number; affectedRows?: number; nextVersion?: number; historyFails?: boolean; revoked?: boolean; inactive?: boolean } = {}) {
  const before = { ...initial, teamId: options.teamId ?? 3, tenantId: options.tenantId ?? 7, version: options.currentVersion ?? 4 };
  let reads = 0;
  const order: string[] = [];
  const lock = vi.fn(async (mode: string) => { expect(mode).toBe("update"); });
  const selectWhere = vi.fn((condition: SQL) => ({
    limit: () => ({
      for: async (mode: string) => {
        await lock(mode);
        const [id, tenantId, teamId] = toParams(condition);
        order.push("read");
        if (id !== before.id || tenantId !== before.tenantId || (teamId !== undefined && teamId !== before.teamId)) return [];
        reads++;
        return [reads === 1 ? before : { ...before, status: "in_review", version: options.nextVersion ?? before.version + 1 }];
      },
    }),
  }));
  const updateWhere = vi.fn(async (_condition: SQL) => {
    order.push("update");
    return [{ affectedRows: options.affectedRows ?? 1 }];
  });
  const set = vi.fn((_patch: unknown) => ({ where: updateWhere }));
  const insert = vi.fn(async (_data: unknown) => {
    order.push("history");
    if (options.historyFails) throw new Error("history unavailable");
  });
  const authLocks: string[] = [];
  const tx = {
    select: () => ({ from: (table: unknown) => {
      if (table === workShiftPendingItems) return { where: selectWhere };
      return { where: () => ({ limit: () => ({ for: async (mode: string) => {
        expect(mode).toBe("update");
        if (table === users) {
          authLocks.push("user");
          return [{id: 42, active: !options.inactive}];
        }
        if (table === localAuthSessions) {
          authLocks.push("session");
          return [{userId:42,expiresAt:new Date("2099-01-01T00:00:00Z"),revokedAt:options.revoked ? new Date() : null}];
        }
        throw new Error("unexpected table");
      } }) }) };
    } }),
    update: () => ({ set }),
    insert: () => ({ values: insert }),
  };
  const transaction = vi.fn(async (operation: (connection: typeof tx) => Promise<unknown>) => {
    order.push("begin");
    try {
      const result = await operation(tx);
      order.push("commit");
      return result;
    } catch (error) {
      order.push("rollback");
      throw error;
    }
  });
  mocks.getDb.mockResolvedValue({ transaction });
  return { order, selectWhere, updateWhere, set, insert, transaction, lock, authLocks };
}

const input = { pendingId: 11, expectedVersion: 4, teamId: 999 };
const caller = () => createWorkShiftOperationsRouter(workShiftOperationsRouterDependencies).createCaller(context());

describe("work shift pending mutations: tenant/team scope and atomic history", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["claim", "setStatus", "resolve"] as const)("enforces resolved team scope for %s", async method => {
    const db = setup({ teamId: 99 });
    const c = caller();
    const result = method === "claim" ? await c.claim(input)
      : method === "setStatus" ? await c.setStatus({ ...input, status: "in_review" })
      : await c.resolve({ ...input, resolution: "resolved", justification: "Ajuste conferido" });
    expect(result).toBeNull();
    expect(toParams(db.selectWhere.mock.calls[0][0])).toEqual([11, 7, 3]);
    expect(db.updateWhere).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([{revoked:true},{inactive:true}])("rejects revocation at the transaction boundary: %j", async options => {
    const db=setup(options);
    await expect(caller().claim(input)).rejects.toMatchObject({code:"UNAUTHORIZED"});
    expect(db.selectWhere).not.toHaveBeenCalled();
    expect(db.updateWhere).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.order).toEqual(["begin","rollback"]);
  });

  it("does not disclose or mutate another tenant", async () => {
    const db = setup({ tenantId: 8 });
    await expect(caller().claim(input)).resolves.toBeNull();
    expect(db.updateWhere).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("rejects a stale version before writing or appending history", async () => {
    const db = setup({ currentVersion: 5 });
    await expect(caller().claim(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.updateWhere).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.order).toEqual(["begin", "read", "rollback"]);
  });

  it("checks the update result instead of treating another version as success", async () => {
    const db = setup({ affectedRows: 0 });
    await expect(caller().claim(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(toParams(db.updateWhere.mock.calls[0][0])).toEqual([11, 7, 3, 4]);
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.order).toEqual(["begin", "read", "update", "rollback"]);
  });

  it("rejects an unexpected version after the write", async () => {
    const db = setup({ nextVersion: 6 });
    await expect(caller().claim(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.order.at(-1)).toBe("rollback");
  });

  it("commits only after scoped mutation and history succeed", async () => {
    const db = setup();
    await expect(caller().claim(input)).resolves.toMatchObject({ id: 11, version: 5, status: "in_review" });
    expect(db.lock).toHaveBeenCalledTimes(2);
    expect(db.authLocks).toEqual(["user","session"]);
    expect(db.transaction).toHaveBeenCalledOnce();
    expect(toParams(db.updateWhere.mock.calls[0][0])).toEqual([11, 7, 3, 4]);
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({
      pendingItemId: 11, tenantId: 7, actorUserId: 42, fromStatus: "open", toStatus: "in_review",
      beforeData: expect.objectContaining({ version: 4 }), afterData: expect.objectContaining({ version: 5 }),
    }));
    expect(db.order).toEqual(["begin", "read", "update", "read", "history", "commit"]);
  });

  it("propagates an audit insert failure to the transaction for rollback", async () => {
    const db = setup({ historyFails: true });
    await expect(caller().claim(input)).rejects.toThrow("history unavailable");
    expect(db.order).toEqual(["begin", "read", "update", "read", "history", "rollback"]);
  });
});
