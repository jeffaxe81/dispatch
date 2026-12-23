import { createHash, timingSafeEqual } from "node:crypto";
import express, { type Express, type Request } from "express";
import { parseAssetInventoryEvent, type AssetInventoryEvent } from "./assetInventoryEventEnvelope";
import { createM15HomologationPool, createMysqlAssetInventoryConsumer } from "./assetInventoryMysqlHomologation";
import type { AssetInventoryEventResult } from "./assetInventoryEventConsumer";

export const DISPATCH_OUTBOX_ROUTE = "/api/v1/inventory/outbox/events";
type Credential = {tenantId:string; digest:Buffer};
type Consumer = {consume(event: AssetInventoryEvent): Promise<AssetInventoryEventResult>};

export function parseDispatchOutboxCredentials(raw: string): Credential[] {
  const invalid = () => new Error("Invalid ASSET_INVENTORY_OUTBOX_CREDENTIALS_JSON");
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) throw invalid();
  const seen = new Set<string>();
  return entries.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).length !== 2 ||
        !Object.hasOwn(entry,"tenantId") || !Object.hasOwn(entry,"tokenSha256") ||
        typeof entry.tenantId !== "string" || !/^[1-9][0-9]{0,15}$/.test(entry.tenantId) ||
        typeof entry.tokenSha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.tokenSha256) ||
        seen.has(entry.tokenSha256)) throw invalid();
    seen.add(entry.tokenSha256);
    return {tenantId:entry.tenantId,digest:Buffer.from(entry.tokenSha256,"hex")};
  });
}

function authenticate(req: Request, credentials: readonly Credential[]): string | undefined {
  let count = 0;
  for (let i=0;i<req.rawHeaders.length;i+=2) if (req.rawHeaders[i]?.toLowerCase()==="authorization") count++;
  const token = typeof req.headers.authorization === "string" && count === 1
    ? /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization)?.[1] : undefined;
  if (!token) return;
  const digest = createHash("sha256").update(token).digest();
  let tenant: string | undefined;
  for (const credential of credentials) if (timingSafeEqual(digest, credential.digest)) tenant = credential.tenantId;
  return tenant;
}

/** HTTP boundary; only the registration function below supplies the durable MySQL consumer. */
export function createDispatchOutboxRouter(credentials: readonly Credential[], consumer: Consumer) {
  const router = express.Router();
  router.post(DISPATCH_OUTBOX_ROUTE,
    (req,res,next) => {
      res.setHeader("Cache-Control","no-store");
      // Direct loopback is permitted for laboratory runs; off-host transport must be TLS.
      if (!req.secure && !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) {
        res.status(403).json({code:"asset_event.transport_required"}); return;
      }
      const tenant = authenticate(req,credentials);
      if (!tenant) { res.status(401).json({code:"asset_event.unauthorized"}); return; }
      if (!req.is("application/json")) { res.status(415).json({code:"asset_event.invalid"}); return; }
      res.locals.inventoryOutboxTenant = tenant;
      next();
    },
    express.raw({type:"application/json",limit:2*1024*1024,inflate:false}),
    async (req,res) => {
      let event: AssetInventoryEvent;
      let bodySha256: string;
      try {
        if (!Buffer.isBuffer(req.body)) throw new Error();
        bodySha256 = createHash("sha256").update(req.body).digest("hex");
        event = parseAssetInventoryEvent(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(req.body)));
      } catch { res.status(400).json({code:"asset_event.invalid"}); return; }
      if (event.tenantId !== res.locals.inventoryOutboxTenant) {
        res.status(403).json({code:"asset_event.tenant_mismatch"}); return;
      }
      try {
        // Return a durable ACK only after the consumer's transaction resolves.
        const result = await consumer.consume(event);
        if (result.eventId !== event.eventId || !["processed","duplicate","ignored"].includes(result.status)) throw new Error();
        res.status(200).json({ackVersion:"1",receipt:"durable",tenantId:event.tenantId,eventId:event.eventId,bodySha256,status:result.status});
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if (code==="asset_event.unsupported_version") { res.status(422).json({code}); return; }
        if (code==="asset_event.conflict") { res.status(409).json({code}); return; }
        if (code==="asset_event.invalid") { res.status(400).json({code}); return; }
        res.status(503).json({code:"asset_event.reconciliation_required"});
      }
    },
  );
  // Keep parser failures sanitized and never acknowledge partial/compressed bodies.
  router.use(DISPATCH_OUTBOX_ROUTE, (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
    res.status(status===413?413:status===415?415:400).json({code:"asset_event.invalid"});
  });
  return router;
}

/** Opt-in isolated integration; no production registration and no memory/SQLite ACK. */
export function registerDispatchOutboxIngress(app: Express, options: {
  enabled:boolean; isProduction:boolean; legacyEnabled:boolean; credentialsJson:string; mysqlUrl:string;
}) {
  if (!options.enabled) return undefined;
  if (options.isProduction || options.legacyEnabled) throw new Error("Dispatch outbox requires isolated non-production mode without legacy event ingress");
  const credentials = parseDispatchOutboxCredentials(options.credentialsJson);
  const pool = createM15HomologationPool(options.mysqlUrl);
  app.use(createDispatchOutboxRouter(credentials,createMysqlAssetInventoryConsumer(pool)));
  return {close:()=>pool.end()};
}
