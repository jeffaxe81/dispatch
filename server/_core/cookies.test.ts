import { describe, expect, it } from "vitest";
import express, { type Request } from "express";
import type { Server } from "node:http";
import { getSessionCookieOptions } from "./cookies";
import { requireSameOriginTrpcMutation } from "./trpcCsrf";
import { COOKIE_NAME } from "../../shared/const";

describe("cookies de sessão", () => {
  it.each([
    [false, "http", false],
    [true, "https", true],
    [false, "https", true],
  ] as const)("usa SameSite Lax, HttpOnly e Secure conforme TLS (%s, %s)", (secure, protocol, expectedSecure) => {
    const options = getSessionCookieOptions({ secure, protocol } as Request);
    expect(options).toEqual({ httpOnly: true, sameSite: "lax", secure: expectedSecure, path: "/" });
    expect(options).not.toHaveProperty("domain");
  });

  it("não confia diretamente em X-Forwarded-Proto", () => {
    expect(getSessionCookieOptions({
      secure: false, protocol: "http", headers: { "x-forwarded-proto": "https" },
    } as Request)).toMatchObject({ sameSite: "lax", secure: false });
  });
});

// Real Express serialization and forwarding-header interpretation, on a
// disposable loopback HTTP listener. This is not a browser/TLS handshake or
// an authentication test; actual session lifecycle is covered by R004.
async function withProbe(trustProxy: boolean, run: (origin: string) => Promise<void>) {
  const app = express();
  app.set("trust proxy", trustProxy ? 1 : false);
  app.use(requireSameOriginTrpcMutation);
  app.post("/login", (req, res) => {
    res.cookie(COOKIE_NAME, "synthetic-unit-cookie", getSessionCookieOptions(req));
    res.sendStatus(204);
  });
  app.post("/logout", (req, res) => {
    res.clearCookie(COOKIE_NAME, getSessionCookieOptions(req));
    res.sendStatus(204);
  });
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Invalid loopback probe address");
    await run("http://127.0.0.1:" + address.port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

describe("serialização HTTP de cookies e proxy", () => {
  it.each([false, true])("preserva atributos em login/logout (trust proxy=%s)", async trusted => {
    await withProbe(trusted, async origin => {
      for (const route of ["login", "logout"]) {
        const response = await fetch(origin + "/" + route, {
          method: "POST", headers: {
            "sec-fetch-site": "same-origin", "x-forwarded-proto": "https",
            cookie: COOKIE_NAME + "=synthetic-unit-cookie",
          },
          signal: AbortSignal.timeout(5000),
        });
        expect(response.status).toBe(204);
        const cookie = response.headers.get("set-cookie") ?? "";
        expect(cookie).toContain(COOKIE_NAME + "=");
        expect(cookie).toMatch(/; HttpOnly(?:;|$)/i);
        expect(cookie).toMatch(/; SameSite=Lax(?:;|$)/i);
        expect(cookie).toMatch(/; Path=\/(?:;|$)/i);
        expect(cookie).not.toMatch(/; Domain=/i);
        expect(/; Secure(?:;|$)/i.test(cookie)).toBe(trusted);
        if (route === "logout") expect(cookie).toMatch(/; Expires=Thu, 01 Jan 1970/i);
      }
      const rejected = await fetch(origin + "/login", {
        method: "POST", headers: {
          "sec-fetch-site": "cross-site", "x-forwarded-proto": "https",
          cookie: COOKIE_NAME + "=synthetic-unit-cookie",
        }, signal: AbortSignal.timeout(5000),
      });
      expect(rejected.status).toBe(403);
      expect(rejected.headers.get("set-cookie")).toBeNull();
    });
  }, 15000);
});
