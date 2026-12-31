import { createHash } from "node:crypto";
import type { Express, NextFunction, Request, Response, Router } from "express";
import express from "express";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { INCIDENT_PRIORITIES, INCIDENT_STATUSES } from "../shared/operations";
import type { User } from "../drizzle/schema";
import { assertOrganizationPermission, assertPermission, assertTeamScope, resolveAuthorizedTeamFilter } from "./accessControl";
import { assertCanReadIncident } from "./authorization";
import { authenticateLocalRequest } from "./localAuth";
import { buildPublicRestV1OpenApiDocument, PUBLIC_REST_V1_API_VERSION } from "./publicRestV1OpenApi";
import {
  assertTeamTenant,
  getIncidentForTenant,
  listIncidentSnapshotForAgent,
  listIncidentsForTenant,
  requireActiveTenant,
} from "./tenantOperational";

type AuthenticatedUser = Pick<User, "id" | "openId" | "role" | "operationalRole" | "teamId" | "active">;

export type PublicRestV1AuditRecord = {
  apiVersion: typeof PUBLIC_REST_V1_API_VERSION;
  route: string;
  actorUserId: number;
  tenantId: number | null;
  teamId: number | null;
  statusCode: number;
  itemCount: number;
  snapshotVersion: string | null;
  occurredAt: string;
};

export type PublicRestV1Deps = {
  enabled: boolean;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  now?: () => number;
  authenticate?: (req: Request) => Promise<AuthenticatedUser | null>;
  requireTenant?: (user: AuthenticatedUser, req: Request) => Promise<number>;
  assertViewPermission?: (user: AuthenticatedUser, permission: "occurrences.view" | "reports.view") => Promise<void>;
  resolveTeamFilter?: (user: AuthenticatedUser, requestedTeamId: number | undefined, tenantId: number) => Promise<number | undefined>;
  assertTeamBelongsToTenant?: (tenantId: number, teamId: number) => Promise<void>;
  assertTeamReadScope?: (user: AuthenticatedUser, teamId: number, tenantId: number) => Promise<void>;
  assertOrgReadScope?: (user: AuthenticatedUser, tenantId: number) => Promise<void>;
  listIncidents?: (tenantId: number, input: {
    page: number;
    pageSize: number;
    status?: (typeof INCIDENT_STATUSES)[number];
    priority?: (typeof INCIDENT_PRIORITIES)[number];
    teamId?: number;
  }) => Promise<{
    rows: Array<{
      incident: {
        id: number;
        code: string;
        category: string;
        status: string;
        priority: string;
        statusRevision?: number;
        assignedTeamId?: number | null;
        createdAt: Date;
      };
      teamCode: string | null;
    }>;
    total: number;
  }>;
  getIncident?: (tenantId: number, incidentId: number) => Promise<{
    incident: {
      id: number;
      code: string;
      category: string;
      status: string;
      priority: string;
      statusRevision?: number;
      assignedTeamId?: number | null;
      createdAt: Date;
    };
    teamCode: string | null;
  } | undefined>;
  listFieldAssignments?: (tenantId: number, user: AuthenticatedUser, pageSize: number, cursor?: string) => Promise<{
    rows: Array<{
      incident: {
        id: number;
        code: string;
        status: string;
        priority: string;
        statusRevision?: number;
      };
    }>;
    nextCursor: string | null;
  }>;
  auditRead?: (record: PublicRestV1AuditRecord) => void | Promise<void>;
};

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(INCIDENT_STATUSES).optional(),
  priority: z.enum(INCIDENT_PRIORITIES).optional(),
  teamId: z.coerce.number().int().positive().optional(),
}).strict();

const fieldAssignmentsQuerySchema = z.object({
  pageSize: z.coerce.number().int().min(1).max(50).default(25),
  cursor: z.string().trim().min(1).max(256).optional(),
}).strict();

const positiveIntParamSchema = z.string().regex(/^[1-9]\d*$/).transform(Number);

function computeSnapshotVersion(parts: unknown): string {
  return `v1-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16)}`;
}

function setSecurityHeaders(res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-API-Version", PUBLIC_REST_V1_API_VERSION);
  res.removeHeader("Access-Control-Allow-Origin");
}

function isCrossOriginRequest(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== "string") return false;
  const host = req.headers.host;
  if (!host) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() !== host.toLowerCase();
  } catch {
    return true;
  }
}

function mapErrorStatus(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof TRPCError) {
    switch (error.code) {
      case "UNAUTHORIZED":
        return { status: 401, code: "UNAUTHORIZED", message: error.message };
      case "FORBIDDEN":
        return { status: 403, code: "FORBIDDEN", message: error.message };
      case "NOT_FOUND":
        return { status: 404, code: "NOT_FOUND", message: error.message };
      case "CONFLICT":
        return { status: 409, code: "CONFLICT", message: error.message };
      case "BAD_REQUEST":
        return { status: 400, code: "BAD_REQUEST", message: error.message };
      case "TOO_MANY_REQUESTS":
        return { status: 429, code: "TOO_MANY_REQUESTS", message: error.message };
      default:
        return { status: 500, code: "INTERNAL_ERROR", message: "Erro interno ao consultar a API REST v1." };
    }
  }
  return { status: 500, code: "INTERNAL_ERROR", message: "Erro interno ao consultar a API REST v1." };
}

function createSlidingWindowRateLimiter(maxRequests: number, windowMs: number, now: () => number) {
  const buckets = new Map<string, number[]>();
  return (key: string): { allowed: boolean; retryAfterSeconds: number } => {
    const current = now();
    const cutoff = current - windowMs;
    const timestamps = (buckets.get(key) ?? []).filter(ts => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] ?? current;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - current) / 1000));
      buckets.set(key, timestamps);
      return { allowed: false, retryAfterSeconds };
    }
    timestamps.push(current);
    buckets.set(key, timestamps);
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

export function createPublicRestV1Router(deps: PublicRestV1Deps): Router {
  const router = express.Router();
  const now = deps.now ?? (() => Date.now());
  const checkRateLimit = createSlidingWindowRateLimiter(
    deps.rateLimitMax ?? 60,
    deps.rateLimitWindowMs ?? 60_000,
    now,
  );

  const authenticate = deps.authenticate ?? (async (req: Request) => {
    const user = await authenticateLocalRequest(req);
    return user ?? null;
  });
  const requireTenant = deps.requireTenant ?? ((user, req) => requireActiveTenant(user, req));
  const assertViewPermission = deps.assertViewPermission ?? ((user, permission) => assertPermission(user, permission));
  const resolveTeamFilter = deps.resolveTeamFilter ?? ((user, teamId, tenantId) =>
    resolveAuthorizedTeamFilter(user, teamId, "occurrences.view", tenantId));
  const assertTeamBelongsToTenant = deps.assertTeamBelongsToTenant ?? ((tenantId, teamId) => assertTeamTenant(tenantId, teamId));
  const assertTeamReadScope = deps.assertTeamReadScope ?? ((user, teamId, tenantId) =>
    assertTeamScope(user, teamId, "occurrences.view", tenantId));
  const assertOrgReadScope = deps.assertOrgReadScope ?? ((user, tenantId) =>
    assertOrganizationPermission(user, "occurrences.view", tenantId));
  const listIncidents = deps.listIncidents ?? ((tenantId, input) => listIncidentsForTenant(tenantId, input));
  const getIncident = deps.getIncident ?? ((tenantId, incidentId) => getIncidentForTenant(tenantId, incidentId));
  const listFieldAssignments = deps.listFieldAssignments ?? (async (tenantId, user, pageSize, cursor) => {
    if (!user.teamId) throw new TRPCError({ code: "FORBIDDEN", message: "Agente sem equipe vinculada." });
    await assertTeamBelongsToTenant(tenantId, user.teamId);
    await assertTeamReadScope(user, user.teamId, tenantId);
    const scopeKey = createHash("sha256").update(`${user.id}:${tenantId}:${user.teamId}`).digest("hex");
    return listIncidentSnapshotForAgent(
      tenantId,
      { page: 1, pageSize, teamId: user.teamId },
      async () => scopeKey,
      cursor,
    );
  });

  // Security headers, opt-in feature gate, strict CORS denial, and read-only enforcement.
  router.use((req: Request, res: Response, next: NextFunction) => {
    setSecurityHeaders(res);
    if (!deps.enabled) {
      res.status(404).json({
        error: "PUBLIC_REST_V1_DISABLED",
        message: "API REST pública v1 não habilitada neste ambiente.",
      });
      return;
    }
    if (isCrossOriginRequest(req)) {
      res.status(403).json({
        error: "PUBLIC_REST_CROSS_ORIGIN_DENIED",
        message: "Origens cross-site não são permitidas sem gateway CORS homologado.",
      });
      return;
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      res.status(405).json({
        error: "METHOD_NOT_ALLOWED",
        message: "A trilha v1 da API REST pública suporta somente operações GET de leitura.",
      });
      return;
    }
    next();
  });

  const requireAuthenticatedActor = async (req: Request, res: Response): Promise<AuthenticatedUser | null> => {
    let user: AuthenticatedUser | null = null;
    try {
      user = await authenticate(req);
    } catch {
      user = null;
    }
    if (!user) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Autenticação obrigatória para a API REST v1." });
      return null;
    }
    if (!user.active) {
      res.status(403).json({ error: "FORBIDDEN", message: "Usuário operacional inativo." });
      return null;
    }
    const rateKey = `user:${user.id}:${req.ip || "local"}`;
    const limit = checkRateLimit(rateKey);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      res.status(429).json({
        error: "PUBLIC_REST_RATE_LIMITED",
        message: "Limite temporário de requisições excedido. Aguarde antes de consultar novamente.",
      });
      return null;
    }
    return user;
  };

  const emitAudit = async (record: Omit<PublicRestV1AuditRecord, "apiVersion" | "occurredAt">) => {
    if (!deps.auditRead) return;
    await deps.auditRead({
      ...record,
      apiVersion: PUBLIC_REST_V1_API_VERSION,
      occurredAt: new Date(now()).toISOString(),
    });
  };

  router.get("/openapi.json", async (req, res) => {
    const user = await requireAuthenticatedActor(req, res);
    if (!user) return;
    try {
      try {
        await assertViewPermission(user, "occurrences.view");
      } catch {
        await assertViewPermission(user, "reports.view");
      }
      const doc = buildPublicRestV1OpenApiDocument();
      await emitAudit({
        route: "GET /api/v1/openapi.json",
        actorUserId: user.id,
        tenantId: null,
        teamId: null,
        statusCode: 200,
        itemCount: Object.keys(doc.paths).length,
        snapshotVersion: doc.info.version,
      });
      res.status(200).json(doc);
    } catch (error) {
      const mapped = mapErrorStatus(error);
      res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
  });

  router.get("/incidents", async (req, res) => {
    const user = await requireAuthenticatedActor(req, res);
    if (!user) return;
    const parsedQuery = listQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(422).json({
        error: "INVALID_QUERY",
        message: "Parâmetros de consulta inválidos para a listagem REST v1.",
      });
      return;
    }
    try {
      const tenantId = await requireTenant(user, req);
      const teamId = await resolveTeamFilter(user, parsedQuery.data.teamId, tenantId);
      if (teamId !== undefined) await assertTeamBelongsToTenant(tenantId, teamId);
      const result = await listIncidents(tenantId, {
        page: parsedQuery.data.page,
        pageSize: parsedQuery.data.pageSize,
        status: parsedQuery.data.status,
        priority: parsedQuery.data.priority,
        teamId,
      });
      const items = result.rows.map(({ incident, teamCode }) => ({
        id: incident.id,
        code: incident.code,
        category: incident.category,
        status: incident.status,
        priority: incident.priority,
        statusRevision: incident.statusRevision ?? 1,
        teamCode: teamCode ?? null,
        createdAt: incident.createdAt.toISOString(),
      }));
      const snapshotVersion = computeSnapshotVersion({
        tenantId,
        teamId: teamId ?? null,
        page: parsedQuery.data.page,
        pageSize: parsedQuery.data.pageSize,
        total: result.total,
        revisions: items.map(item => [item.id, item.statusRevision]),
      });
      await emitAudit({
        route: "GET /api/v1/incidents",
        actorUserId: user.id,
        tenantId,
        teamId: teamId ?? null,
        statusCode: 200,
        itemCount: items.length,
        snapshotVersion,
      });
      res.status(200).json({
        apiVersion: PUBLIC_REST_V1_API_VERSION,
        snapshotVersion,
        generatedAt: new Date(now()).toISOString(),
        tenantId,
        pagination: {
          page: parsedQuery.data.page,
          pageSize: parsedQuery.data.pageSize,
          total: result.total,
          hasNextPage: parsedQuery.data.page * parsedQuery.data.pageSize < result.total,
        },
        items,
      });
    } catch (error) {
      const mapped = mapErrorStatus(error);
      res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
  });

  router.get("/incidents/:incidentId", async (req, res) => {
    const user = await requireAuthenticatedActor(req, res);
    if (!user) return;
    const parsedId = positiveIntParamSchema.safeParse(req.params.incidentId);
    if (!parsedId.success) {
      res.status(422).json({
        error: "INVALID_INCIDENT_ID",
        message: "Identificador de ocorrência inválido.",
      });
      return;
    }
    try {
      const tenantId = await requireTenant(user, req);
      await assertViewPermission(user, "occurrences.view");
      const found = await getIncident(tenantId, parsedId.data);
      if (!found) {
        res.status(404).json({ error: "NOT_FOUND", message: "Ocorrência não encontrada neste tenant." });
        return;
      }
      if (found.incident.assignedTeamId) {
        await assertTeamReadScope(user, found.incident.assignedTeamId, tenantId);
      } else {
        await assertOrgReadScope(user, tenantId);
      }
      assertCanReadIncident(user, found.incident as any);
      const item = {
        id: found.incident.id,
        code: found.incident.code,
        category: found.incident.category,
        status: found.incident.status,
        priority: found.incident.priority,
        statusRevision: found.incident.statusRevision ?? 1,
        teamCode: found.teamCode ?? null,
        createdAt: found.incident.createdAt.toISOString(),
      };
      const snapshotVersion = computeSnapshotVersion({ tenantId, id: item.id, statusRevision: item.statusRevision });
      await emitAudit({
        route: "GET /api/v1/incidents/:incidentId",
        actorUserId: user.id,
        tenantId,
        teamId: found.incident.assignedTeamId ?? null,
        statusCode: 200,
        itemCount: 1,
        snapshotVersion,
      });
      res.status(200).json({
        apiVersion: PUBLIC_REST_V1_API_VERSION,
        snapshotVersion,
        generatedAt: new Date(now()).toISOString(),
        tenantId,
        item,
      });
    } catch (error) {
      const mapped = mapErrorStatus(error);
      res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
  });

  router.get("/field/assignments", async (req, res) => {
    const user = await requireAuthenticatedActor(req, res);
    if (!user) return;
    const parsedQuery = fieldAssignmentsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(422).json({
        error: "INVALID_QUERY",
        message: "Parâmetros inválidos para consulta de despachos de campo.",
      });
      return;
    }
    try {
      if (user.operationalRole !== "agente" || !user.teamId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Consulta de campo restrita a agente autenticado com equipe vinculada." });
      }
      const tenantId = await requireTenant(user, req);
      await assertViewPermission(user, "occurrences.view");
      const snapshot = await listFieldAssignments(tenantId, user, parsedQuery.data.pageSize, parsedQuery.data.cursor);
      const items = snapshot.rows.map(({ incident }) => ({
        id: incident.id,
        code: incident.code,
        status: incident.status,
        priority: incident.priority,
        statusRevision: incident.statusRevision ?? 1,
      }));
      const snapshotVersion = computeSnapshotVersion({
        tenantId,
        teamId: user.teamId,
        revisions: items.map(item => [item.id, item.statusRevision]),
      });
      await emitAudit({
        route: "GET /api/v1/field/assignments",
        actorUserId: user.id,
        tenantId,
        teamId: user.teamId,
        statusCode: 200,
        itemCount: items.length,
        snapshotVersion,
      });
      res.status(200).json({
        apiVersion: PUBLIC_REST_V1_API_VERSION,
        snapshotVersion,
        nextCursor: snapshot.nextCursor,
        items,
      });
    } catch (error) {
      const mapped = mapErrorStatus(error);
      res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
    }
  });

  return router;
}

export function registerPublicRestV1Routes(app: Express, deps: PublicRestV1Deps) {
  app.use("/api/v1", createPublicRestV1Router(deps));
}
