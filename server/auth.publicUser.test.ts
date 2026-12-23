import { describe, expect, it } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import type { User } from "../drizzle/schema";

const at = new Date("2026-11-01T00:00:00Z");
const account = {
  id: 42, openId: "synthetic-account", username: "synthetic-user",
  name: "Synthetic user", email: null, loginMethod: "local_password",
  role: "user", operationalRole: "agente", teamId: 7, active: true,
  createdAt: at, updatedAt: at, lastSignedIn: at,
  passwordHash: "synthetic-hash-not-a-real-credential",
  failedLoginAttempts: 3, lockedUntil: at,
  futurePrivateColumn: "synthetic-future-private-value",
} satisfies User & { futurePrivateColumn: string };

function caller(user: User | null) {
  return appRouter.createCaller({
    user,
    req: { headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  });
}

describe("auth.me public user projection", () => {
  it("returns only the explicit public fields, preserving client compatibility", async () => {
    expect(await caller(account).auth.me()).toStrictEqual({
      id: 42, openId: "synthetic-account", username: "synthetic-user",
      name: "Synthetic user", email: null, loginMethod: "local_password",
      role: "user", operationalRole: "agente", teamId: 7, active: true,
      createdAt: at, updatedAt: at, lastSignedIn: at,
    });
  });

  it("keeps the unauthenticated contract as null", async () => {
    expect(await caller(null).auth.me()).toBeNull();
  });
});
