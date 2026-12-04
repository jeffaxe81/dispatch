import { describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { appRouter } from "./routers";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";

type CookieCall = {
  name: string;
  options: Record<string, unknown>;
};

type AuthenticatedUser = NonNullable<TrpcContext["user"]>;

function createAuthContext(): { ctx: TrpcContext; clearedCookies: CookieCall[] } {
  const clearedCookies: CookieCall[] = [];

  const user: AuthenticatedUser = {
    id: 1,
    openId: "sample-user",
    email: "sample@example.com",
    name: "Sample User",
    loginMethod: "manus",
    role: "user",
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  };

  const ctx: TrpcContext = {
    user,
    req: {
      protocol: "https",
      headers: {},
    } as TrpcContext["req"],
    res: {
      clearCookie: (name: string, options: Record<string, unknown>) => {
        clearedCookies.push({ name, options });
      },
    } as TrpcContext["res"],
  };

  return { ctx, clearedCookies };
}

describe("auth.logout", () => {
  it("clears the session cookie and reports success", async () => {
    const { ctx, clearedCookies } = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.auth.logout();

    expect(result).toEqual({ success: true });
    expect(clearedCookies).toHaveLength(1);
    expect(clearedCookies[0]?.name).toBe(COOKIE_NAME);
    expect(clearedCookies[0]?.options).toMatchObject({
      secure: true,
      sameSite: "lax",
      httpOnly: true,
      path: "/",
    });
    expect(clearedCookies[0]?.options).not.toHaveProperty("domain");
    expect(clearedCookies[0]?.options).not.toHaveProperty("maxAge");
    expect(clearedCookies[0]?.options).not.toHaveProperty("expires");
  });

  it("emits an expired secure session cookie through Express HTTP", async () => {
    const app = express();
    app.post("/logout-test", async (_req, res, next) => {
      try {
        const { ctx } = createAuthContext();
        ctx.res = res;
        const result = await appRouter.createCaller(ctx).auth.logout();
        res.json(result);
      } catch (error) {
        next(error);
      }
    });
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve, reject) => {
        if (server.listening) { resolve(); return; }
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const port = (server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/logout-test`, { method: "POST" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      const cookie = cookies[0]!;
      expect(cookie.startsWith(`${COOKIE_NAME}=;`)).toBe(true);
      expect(cookie).toMatch(/;\s*Path=\//i);
      expect(cookie).toMatch(/;\s*HttpOnly(?:;|$)/i);
      expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax(?:;|$)/i);
      expect(cookie).not.toMatch(/;\s*Domain=/i);
      expect(cookie).not.toMatch(/;\s*Max-Age=/i);
      const expires = /;\s*Expires=([^;]+)/i.exec(cookie)?.[1];
      expect(expires).toBeDefined();
      expect(Date.parse(expires!)).toBeLessThan(Date.now());
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
