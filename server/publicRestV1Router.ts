import { createHash } from "node:crypto";
import type { Express, NextFunction, Request, Response, Router } from "express";
import express from "express";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { INCIDENT_PRIORITIES, INCIDENT_STATUSES, INCIDENT_TRANSITIONS, type IncidentStatus } from "../shared/operations";
import type { User } from "../drizzle/schema";
import { assertOrganizationPermission, assertPermission, assertTeamScope, resolveAuthorizedTeamFilter } from "./accessControl";
import { assertCanReadIncident } from "./authorization";
import { authenticateLocalRequest } from "./localAuth";
import {
  extractBearerToken,
  hasPublicRestScope,
  verifyPublicRestBearerToken,
  type PublicRestBearerClaims,
  type PublicRestScope,
} from "./publicRestV1Auth";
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

export type PublicRestV2FieldActionInput = {
  tenantId: number;
  teamId: number;
  actorUserId: number;
  incidentId: number;
  idempotencyKey: string;
  expectedStatus: IncidentStatus;
  expectedRevision: number;
  nextStatus: IncidentStatus;
  note: string;
};

export type PublicRestV2FieldActionResult = {
  incidentId: number;
  code: string;
  status: IncidentStatus;
  statusRevision: number;
};

export type PublicRestV1Deps = {
  enabled: boolean;
  mutationsEnabled?: boolean;
  bearerSigningKey?: string;
  isBearerTokenRevoked?: (jti: string) => boolean | Promise<boolean>;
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
  executeFieldAction?: (input: PublicRestV2FieldActionInput) => Promise<PublicRestV2FieldActionResult>;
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

const fieldActionBodySchema = z.object({
  expectedStatus: z.enum(INCIDENT_STATUSES),
  expectedRevision: z.number().int().positive(),
  nextStatus: z.enum(INCIDENT_STATUSES),
  note: z.string().trim().min(3).max(1000),
}).strict();

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{16,128}$/;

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

type AuthenticatedActorContext = {
  user: AuthenticatedUser;
  bearerClaims: PublicRestBearerClaims | null;
};

type IdempotencyReceipt = {
  payloadHash: string;
  responseBody: {
    apiVersion: typeof PUBLIC_REST_V1_API_VERSION;
    idempotencyKey: string;
    replayed: boolean;
    snapshotVersion: string;
    result: PublicRestV2FieldActionResult;
  };
};

export function createPublicRestV1Router(deps: PublicRestV1Deps): Router {
  const router = express.Router();
  const now = deps.now ?? (() => Date.now());
  const mutationsEnabled = Boolean(deps.mutationsEnabled);
  const idempotencyReceipts = new Map<string, IdempotencyReceipt>();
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

  // Security headers, opt-in feature gate, strict CORS denial, and read-only / V2 method enforcement.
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
    const isV2FieldActionPost =
      mutationsEnabled &&
      req.method === "POST" &&
      /^\/field\/assignments\/[^/]+\/actions\/?$/.test(req.path);
    if (req.method !== "GET" && !isV2FieldActionPost) {
      res.setHeader("Allow", "GET");
      res.status(405).json({
        error: "METHOD_NOT_ALLOWED",
        message: mutationsEnabled
          ? "Método HTTP não permitido nesta rota da API REST pública."
          : "A trilha v1 da API REST pública suporta somente operações GET de leitura.",
      });
      return;
    }
    next();
  });

  const requireAuthenticatedActor = async (
    req: Request,
    res: Response,
    requiredScope?: PublicRestScope,
  ): Promise<AuthenticatedActorContext | null> => {
    let user: AuthenticatedUser | null = null;
    let bearerClaims: PublicRestBearerClaims | null = null;
    const rawBearer = extractBearerToken(req);

    // R072: Dedicated scoped Bearer authentication takes precedence when configured.
    if (deps.bearerSigningKey) {
      bearerClaims = await verifyPublicRestBearerToken(rawBearer, deps.bearerSigningKey, {
        now: new Date(now()),
        isRevoked: deps.isBearerTokenRevoked,
      });
      if (!bearerClaims) {
        res.status(401).json({
          error: "UNAUTHORIZED",
          message: "Credencial Bearer escopada obrigatória, inválida ou revogada.",
        });
        return null;
      }
      if (requiredScope && !hasPublicRestScope(bearerClaims, requiredScope)) {
        res.status(403).json({
          error: "FORBIDDEN",
          message: `Escopo insuficiente na credencial Bearer: requer ${requiredScope}.`,
        });
        return null;
      }
      user = {
        id: bearerClaims.userId,
        openId: `public-rest:${bearerClaims.userId}`,
        role: "user",
        operationalRole: bearerClaims.operationalRole,
        teamId: bearerClaims.teamId,
        active: true,
      };
    } else {
      try {
        user = await authenticate(req);
      } catch {
        user = null;
      }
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
    return { user, bearerClaims };
  };

  const resolveActorTenant = async (actor: AuthenticatedActorContext, req: Request): Promise<number> => {
    if (actor.bearerClaims) {
      // Never allow client header to escape the tenant bound inside the verified Bearer token.
      const headerOrg = req.headers["x-organization-id"];
      if (headerOrg !== undefined && String(headerOrg) !== String(actor.bearerClaims.tenantId)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "O cabeçalho x-organization-id diverge do tenant vinculado ao token." });
      }
      return actor.bearerClaims.tenantId;
    }
    return requireTenant(actor.user, req);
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
    const actor = await requireAuthenticatedActor(req, res, "openapi.read");
    if (!actor) return;
    const { user } = actor;
    try {
      if (!actor.bearerClaims) {
        try {
          await assertViewPermission(user, "occurrences.view");
        } catch {
          await assertViewPermission(user, "reports.view");
        }
      }
      const doc = buildPublicRestV1OpenApiDocument({ includeV2Mutations: mutationsEnabled });
      await emitAudit({
        route: "GET /api/v1/openapi.json",
        actorUserId: user.id,
        tenantId: actor.bearerClaims?.tenantId ?? null,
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
    const actor = await requireAuthenticatedActor(req, res, "incidents.read");
    if (!actor) return;
    const { user } = actor;
    const parsedQuery = listQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(422).json({
        error: "INVALID_QUERY",
        message: "Parâmetros de consulta inválidos para a listagem REST v1.",
      });
      return;
    }
    try {
      const tenantId = await resolveActorTenant(actor, req);
      const teamId = actor.bearerClaims
        ? (actor.bearerClaims.teamId ?? parsedQuery.data.teamId)
        : await resolveTeamFilter(user, parsedQuery.data.teamId, tenantId);
      if (actor.bearerClaims?.teamId && parsedQuery.data.teamId && parsedQuery.data.teamId !== actor.bearerClaims.teamId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Equipe solicitada diverge do escopo vinculado ao token." });
      }
      if (teamId !== undefined && !actor.bearerClaims) await assertTeamBelongsToTenant(tenantId, teamId);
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
    const actor = await requireAuthenticatedActor(req, res, "incidents.read");
    if (!actor) return;
    const { user } = actor;
    const parsedId = positiveIntParamSchema.safeParse(req.params.incidentId);
    if (!parsedId.success) {
      res.status(422).json({
        error: "INVALID_INCIDENT_ID",
        message: "Identificador de ocorrência inválido.",
      });
      return;
    }
    try {
      const tenantId = await resolveActorTenant(actor, req);
      if (!actor.bearerClaims) await assertViewPermission(user, "occurrences.view");
      const found = await getIncident(tenantId, parsedId.data);
      if (!found) {
        res.status(404).json({ error: "NOT_FOUND", message: "Ocorrência não encontrada neste tenant." });
        return;
      }
      if (!actor.bearerClaims) {
        if (found.incident.assignedTeamId) {
          await assertTeamReadScope(user, found.incident.assignedTeamId, tenantId);
        } else {
          await assertOrgReadScope(user, tenantId);
        }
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
    const actor = await requireAuthenticatedActor(req, res, "field.read");
    if (!actor) return;
    const { user } = actor;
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
      const tenantId = await resolveActorTenant(actor, req);
      if (!actor.bearerClaims) await assertViewPermission(user, "occurrences.view");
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

  // Issue #254 (Trilha V2): Idempotent, revision-fenced field transition (opt-in only).
  router.post(
    "/field/assignments/:incidentId/actions",
    express.json({ limit: "32kb" }),
    async (req, res) => {
      const actor = await requireAuthenticatedActor(req, res, "field.transition");
      if (!actor) return;
      const { user } = actor;
      const parsedId = positiveIntParamSchema.safeParse(req.params.incidentId);
      if (!parsedId.success) {
        res.status(422).json({ error: "INVALID_INCIDENT_ID", message: "Identificador de ocorrência inválido." });
        return;
      }
      const rawKey = req.headers["idempotency-key"];
      const idempotencyKey = typeof rawKey === "string" ? rawKey.trim() : "";
      if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
        res.status(422).json({
          error: "INVALID_IDEMPOTENCY_KEY",
          message: "Cabeçalho Idempotency-Key obrigatório (16 a 128 caracteres seguros).",
        });
        return;
      }
      const parsedBody = fieldActionBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        res.status(422).json({
          error: "INVALID_PAYLOAD",
          message: "Corpo inválido: informe expectedStatus, expectedRevision, nextStatus e note.",
        });
        return;
      }
      const allowedNext = INCIDENT_TRANSITIONS[parsedBody.data.expectedStatus] ?? [];
      if (!allowedNext.includes(parsedBody.data.nextStatus)) {
        res.status(422).json({
          error: "INVALID_TRANSITION",
          message: `Transição de ${parsedBody.data.expectedStatus} para ${parsedBody.data.nextStatus} não é permitida.`,
        });
        return;
      }
      try {
        if (user.operationalRole !== "agente" || !user.teamId) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Ação de campo restrita a agente autenticado com equipe vinculada." });
        }
        const tenantId = await resolveActorTenant(actor, req);
        const receiptKey = `${tenantId}:${user.id}:${user.teamId}:${parsedId.data}:${idempotencyKey}`;
        const payloadHash = createHash("sha256")
          .update(JSON.stringify({ incidentId: parsedId.data, ...parsedBody.data }))
          .digest("hex");

        const existing = idempotencyReceipts.get(receiptKey);
        if (existing) {
          if (existing.payloadHash !== payloadHash) {
            res.status(409).json({
              error: "IDEMPOTENCY_KEY_CONFLICT",
              message: "Idempotency-Key já utilizada com payload diferente. Reconcilie o estado antes de gerar nova chave.",
            });
            return;
          }
          await emitAudit({
            route: "POST /api/v1/field/assignments/:incidentId/actions",
            actorUserId: user.id,
            tenantId,
            teamId: user.teamId,
            statusCode: 200,
            itemCount: 1,
            snapshotVersion: existing.responseBody.snapshotVersion,
          });
          res.status(200).json({ ...existing.responseBody, replayed: true });
          return;
        }

        if (!deps.executeFieldAction) {
          res.status(501).json({
            error: "MUTATION_EXECUTOR_UNCONFIGURED",
            message: "Executor transacional V2 não conectado neste ambiente.",
          });
          return;
        }

        const result = await deps.executeFieldAction({
          tenantId,
          teamId: user.teamId,
          actorUserId: user.id,
          incidentId: parsedId.data,
          idempotencyKey,
          expectedStatus: parsedBody.data.expectedStatus,
          expectedRevision: parsedBody.data.expectedRevision,
          nextStatus: parsedBody.data.nextStatus,
          note: parsedBody.data.note,
        });
        const snapshotVersion = computeSnapshotVersion({
          tenantId,
          incidentId: result.incidentId,
          statusRevision: result.statusRevision,
        });
        const responseBody = {
          apiVersion: PUBLIC_REST_V1_API_VERSION,
          idempotencyKey,
          replayed: false,
          snapshotVersion,
          result,
        };
        idempotencyReceipts.set(receiptKey, { payloadHash, responseBody });
        await emitAudit({
          route: "POST /api/v1/field/assignments/:incidentId/actions",
          actorUserId: user.id,
          tenantId,
          teamId: user.teamId,
          statusCode: 200,
          itemCount: 1,
          snapshotVersion,
        });
        res.status(200).json(responseBody);
      } catch (error) {
        const mapped = mapErrorStatus(error);
        res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
      }
    },
  );

  return router;
}

export function registerPublicRestV1Routes(app: Express, deps: PublicRestV1Deps) {
  app.use("/api/v1", createPublicRestV1Router(deps));
}
