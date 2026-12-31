import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { EMBEDDED_APPLICATIONS } from "@shared/embeddedApplications";
import { createEmbeddedApplicationCspMiddleware } from "../embeddedAppCsp";
import { ensureLocalAdministrator } from "../localAuth";
import { registerStorageProxy } from "./storageProxy";
import { rootRouter } from "../rootRouter";
import { alrtIngressJsonErrorHandler, registerAlrtIngressRoutes } from "../alrtIngress";
import { registerMobileHomologationRoutes } from "../mobileHomologationRoutes";
import { registerDispatchOutboxIngress } from "../assetInventoryOutboxIngress";
import { registerAssetInventoryHomologationRoutes } from "../assetInventoryHomologation";
import { registerPublicRestV1Routes } from "../publicRestV1Router";
import { redactSecretsForLog } from "../../shared/logRedaction";
import { createContext } from "./context";
import { requireSameOriginTrpcMutation } from "./trpcCsrf";
import { createGpsIngressGuard, gpsOnlyJsonParser, GPS_ONLY_JSON_LIMIT_BYTES } from "./gpsIngressGuard";
import { createGpsClusterIngressGuard } from "./gpsClusterIngress";
import { reserveGpsClusterIngress } from "../dbLegacy";
import { ENV, validateRuntimeEnv } from "./env";
import { createOperationalHealthRegistry } from "./operationalHealth";
import { installOperationalHealthRuntime } from "./operationalHealthRuntime";
import {
  createD011b1RecoveryRuntime,
  mapHealthTransitionToRecoveryInput,
} from "./recoveryBootstrap";
import { parseServerPort, selectServerPort } from "./serverPort";
import { serveStatic, setupVite } from "./vite";

const HEALTH_WATCHDOG_INTERVAL_MS = 5_000;
const HEALTH_WATCHDOG_POLICY = {
  failuresToUnhealthy: 3,
  successesToRecover: 2,
  cooldownMs: 30_000,
} as const;

async function startServer() {
  if (ENV.isProduction) validateRuntimeEnv();
  await ensureLocalAdministrator();
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self';");
    next();
  });
  const healthRegistry = createOperationalHealthRegistry();
  const recoveryRuntime = createD011b1RecoveryRuntime({
    audit: event => {
      console.warn("Recovery dry-run audit", redactSecretsForLog(event));
    },
  });
  installOperationalHealthRuntime(app, {
    registry: healthRegistry,
    watchdogIntervalMs: HEALTH_WATCHDOG_INTERVAL_MS,
    watchdogPolicy: HEALTH_WATCHDOG_POLICY,
    logTransition: transition => {
      console.warn("Operational health transition", redactSecretsForLog(transition));
    },
    recoveryTransitionHandler: async transition => {
      const input = mapHealthTransitionToRecoveryInput(
        transition,
        transition.to === "healthy" ? HEALTH_WATCHDOG_POLICY.successesToRecover : undefined,
      );
      await recoveryRuntime.orchestrator.handle(input, new Date(transition.occurredAt));
    },
  });
  // Trust exactly one forwarding hop only when deployment explicitly opts in.
  // This makes req.secure/request.ip reliable without trusting spoofed headers.
  app.set("trust proxy", ENV.trustProxy ? 1 : false);
  app.use(createEmbeddedApplicationCspMiddleware(EMBEDDED_APPLICATIONS));
  const server = createServer(app);
  // ALRT owns a strict 256 KiB parser and must be registered before the
  // authenticated application parser to avoid buffering oversized bodies.
  registerAlrtIngressRoutes(app);
  registerMobileHomologationRoutes(app);
  const outboxIngress = registerDispatchOutboxIngress(app, {
    enabled: ENV.assetInventoryOutboxEnabled,
    isProduction: ENV.isProduction,
    legacyEnabled: ENV.assetInventoryHomologationEnabled,
    credentialsJson: ENV.assetInventoryOutboxCredentialsJson,
    mysqlUrl: ENV.assetInventoryHomologationMysqlUrl,
  });
  if (outboxIngress) server.once("close", () => { void outboxIngress.close().catch(() => console.error("Inventory outbox pool shutdown failed")); });
  // GPS-specific pre-authentication admission, before generic body buffering.
  app.use("/api/trpc", createGpsIngressGuard(), createGpsClusterIngressGuard(reserveGpsClusterIngress),
    gpsOnlyJsonParser(express.json({ limit: GPS_ONLY_JSON_LIMIT_BYTES })));
  app.use(express.json({ limit: "12mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));
  registerAssetInventoryHomologationRoutes(app, {
    enabled: ENV.assetInventoryHomologationEnabled,
    isProduction: ENV.isProduction,
    apiKey: ENV.assetInventoryHomologationApiKey,
    statePath: ENV.assetInventoryHomologationStatePath,
    mysqlUrl: ENV.assetInventoryHomologationMysqlUrl,
  });
  registerStorageProxy(app);
  registerPublicRestV1Routes(app, {
    enabled: ENV.publicRestV1Enabled,
    mutationsEnabled: ENV.publicRestV2MutationsEnabled,
  });
  app.use(alrtIngressJsonErrorHandler);
  // Reject untrusted cross-origin cookie writes before any tRPC handler runs.
  // External ALRT and other specifically authenticated routes are independent.
  app.use("/api/trpc", requireSameOriginTrpcMutation);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: rootRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const configuredPort = parseServerPort(process.env.PORT);
  const port = await selectServerPort({
    configuredPort,
    isProduction: ENV.isProduction,
  });

  if (port !== configuredPort) {
    console.log(`Port ${configuredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

startServer().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

