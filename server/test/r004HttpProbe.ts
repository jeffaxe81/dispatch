// Test-only HTTP/tRPC process. Never import this entrypoint from the application.
import express from "express";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { TRPCError } from "@trpc/server";
import { createPool, type RowDataPacket } from "mysql2";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { users } from "../../drizzle/schema";
import { localAuthSessions } from "../../drizzle/localAuthSessionsSchema";
import { setDbForTesting, reserveGpsClusterIngress } from "../dbLegacy";
import { createContext } from "../_core/context";
import { rootRouter } from "../rootRouter";
import { requireSameOriginTrpcMutation } from "../_core/trpcCsrf";
import { createGpsIngressGuard, gpsOnlyJsonParser, GPS_ONLY_JSON_LIMIT_BYTES } from "../_core/gpsIngressGuard";
import { createGpsClusterIngressGuard } from "../_core/gpsClusterIngress";
import { protectedProcedure, router } from "../_core/trpc";
import { requireOperationalSessionIdentity, revokeLocalSessionFromRequest } from "../localAuth";
import { assertOperationalSessionAtWriteBoundary, hashLocalSessionId } from "../localAuthSessions";

function settings() {
  if (process.env.NODE_ENV !== "test" ||
      process.env.AXE_RUNTIME_ENV !== "homologation" ||
      process.env.AXE_R004_MYSQL_TESTS !== "true") {
    throw new Error("R004 requires explicit test/homologation opt-in.");
  }
  try {
    const url = new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL ?? "");
    const port = Number(url.port || 3306);
    if (url.protocol !== "mysql:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.pathname !== "/dispatch_r004_homologation" ||
        decodeURIComponent(url.username) !== "r004_test" ||
        !url.password || url.search || url.hash ||
        !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port, user: "r004_test", password: decodeURIComponent(url.password),
      database: "dispatch_r004_homologation", timezone: "Z",
      multipleStatements: false, connectTimeout: 10_000,
    };
  } catch {
    throw new Error("R004 requires r004_test on loopback and schema dispatch_r004_homologation.");
  }
}


async function main() {
  if (typeof process.send !== "function") throw new Error("R004 probe requires a test parent.");
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
    throw new Error("R004 probe requires a dedicated test JWT secret.");
  // Use the same mysql2 Pool type as the production Drizzle factory.
  // Each probe has an independent pool, limited to one physical connection.
  const pool = createPool({ ...settings(), connectionLimit: 1 });
  const client = pool.promise();
  try {
    await client.query("SET SESSION time_zone = '+00:00'");
    await client.query("SET SESSION innodb_lock_wait_timeout = 5");
    const [rows] = await client.query<RowDataPacket[]>(
      "SELECT DATABASE() AS db, VERSION() AS version"
    );
    if (rows[0].db !== "dispatch_r004_homologation" || !/^8\.4\./.test(String(rows[0].version)))
      throw new Error("R004 probe refused non-test database.");
    const db = drizzle({ client: pool });
    setDbForTesting(db);

    const probeRouter = router({
      identity: protectedProcedure.query(({ ctx }) => ({ userId: ctx.user.id })),
      // Exercise the actual write-boundary guard and real row locks; no
      // business records are changed by this synthetic mutation.
      guarded: protectedProcedure.mutation(async ({ ctx }) => {
        try {
          const identity = await requireOperationalSessionIdentity(ctx.req, ctx.user.id);
          await db.transaction(async tx => {
            await assertOperationalSessionAtWriteBoundary({
              identity,
              actorUserId: ctx.user.id,
              lockUser: async () => (await tx.select({ id: users.id, active: users.active })
                .from(users).where(eq(users.id, ctx.user.id)).limit(1).for("update"))[0],
              lockSession: async () => (await tx.select({
                userId: localAuthSessions.userId, expiresAt: localAuthSessions.expiresAt,
                revokedAt: localAuthSessions.revokedAt,
              }).from(localAuthSessions)
                .where(eq(localAuthSessions.sessionHash, hashLocalSessionId(identity.jti)))
                .limit(1).for("update"))[0],
            });
          });
          return { allowed: true };
        } catch {
          throw new TRPCError({ code: "UNAUTHORIZED" });
        }
      }),
      logout: protectedProcedure.mutation(async ({ ctx }) => {
        await revokeLocalSessionFromRequest(ctx.req);
        return { revoked: true };
      }),
    });
    const app = express();
    app.disable("x-powered-by");
    app.use("/trpc", createExpressMiddleware({ router: probeRouter, createContext,
      onError() { /* no token, user or database information in logs */ },
    }));
    // Actual composed router and CSRF guard used by the PWA; no bootstrap, external services or static UI.
    app.use("/api/trpc", createGpsIngressGuard(), createGpsClusterIngressGuard(reserveGpsClusterIngress),
      gpsOnlyJsonParser(express.json({ limit: GPS_ONLY_JSON_LIMIT_BYTES })),
      express.json({ limit: "12mb" }), requireSameOriginTrpcMutation,
      createExpressMiddleware({ router: rootRouter, createContext,
        onError() { /* do not log credentials or response payloads */ },
      }));
    const browserDist = process.env.AXE_V8_BROWSER_DIST;
    if (browserDist) {
      app.use(express.static(browserDist));
      app.get(["/", "/login", "/administracao/usuarios"], (_req,res) => res.sendFile(join(browserDist,"index.html")));
    }
    const tlsDirectory = process.env.AXE_V8_TLS_DIR;
    const server = tlsDirectory ? createHttpsServer({
      key: readFileSync(join(tlsDirectory, "key.pem")),
      cert: readFileSync(join(tlsDirectory, "cert.pem")),
    }, app) : createHttpServer(app);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") process.exit(1);
      process.send?.({ type: "ready", port: address.port, pid: process.pid });
    });
    server.on("error", () => process.exit(1));
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      server.close(() => {
        setDbForTesting(null);
        void client.end().then(() => process.exit(0), () => process.exit(1));
      });
      server.closeAllConnections();
    };
    process.once("SIGTERM", stop);
    process.once("disconnect", stop);
  } catch {
    await client.end().catch(() => {});
    throw new Error("R004 probe startup failed.");
  }
}
void main().catch(() => {
  console.error("R004 isolated probe startup failed.");
  process.exit(1);
});
