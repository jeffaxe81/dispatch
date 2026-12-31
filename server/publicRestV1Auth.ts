import { randomBytes } from "node:crypto";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";

/**
 * R072 — Autenticação própria e escopada para a API REST pública v1/v2.
 *
 * Usa emissor ("axe-dispatch-public-rest") e audiência ("axe-dispatch-public-v1")
 * estritamente separados das sessões internas tRPC, exigindo escopos explícitos
 * vinculados ao token e jamais expondo rotas internas.
 */
export const PUBLIC_REST_ISSUER = "axe-dispatch-public-rest" as const;
export const PUBLIC_REST_AUDIENCE = "axe-dispatch-public-v1" as const;

export const PUBLIC_REST_SCOPES = [
  "openapi.read",
  "incidents.read",
  "field.read",
  "field.transition",
] as const;

export type PublicRestScope = (typeof PUBLIC_REST_SCOPES)[number];

export type PublicRestBearerClaims = {
  userId: number;
  tenantId: number;
  teamId: number | null;
  operationalRole: "operador" | "despachador" | "supervisor" | "agente" | "administrador";
  scopes: PublicRestScope[];
  jti: string;
  expiresAt: Date;
};

const VALID_SCOPE_SET = new Set<string>(PUBLIC_REST_SCOPES);
const VALID_ROLES = new Set(["operador", "despachador", "supervisor", "agente", "administrador"]);

function encodeSigningKey(signingKey: string): Uint8Array {
  if (typeof signingKey !== "string" || Buffer.byteLength(signingKey, "utf8") < 32) {
    throw new Error("Chave de assinatura da API REST pública deve ter ao menos 32 bytes.");
  }
  return new TextEncoder().encode(signingKey);
}

export async function issuePublicRestBearerToken(
  input: {
    userId: number;
    tenantId: number;
    teamId?: number | null;
    operationalRole: PublicRestBearerClaims["operationalRole"];
    scopes: readonly PublicRestScope[];
    ttlSeconds?: number;
    jti?: string;
  },
  signingKey: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (!Number.isSafeInteger(input.userId) || input.userId <= 0) throw new Error("userId inválido.");
  if (!Number.isSafeInteger(input.tenantId) || input.tenantId <= 0) throw new Error("tenantId inválido.");
  if (input.teamId != null && (!Number.isSafeInteger(input.teamId) || input.teamId <= 0)) {
    throw new Error("teamId inválido.");
  }
  const uniqueScopes = [...new Set(input.scopes)].filter((s): s is PublicRestScope => VALID_SCOPE_SET.has(s));
  if (uniqueScopes.length === 0) throw new Error("Informe ao menos um escopo válido para o token REST.");
  const ttl = Math.max(30, Math.min(input.ttlSeconds ?? 900, 3600));
  const jti = input.jti ?? randomBytes(32).toString("hex");

  return new SignJWT({
    kind: "public_rest_v1",
    tenantId: input.tenantId,
    teamId: input.teamId ?? null,
    operationalRole: input.operationalRole,
    scopes: uniqueScopes,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(String(input.userId))
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + ttl)
    .setIssuer(PUBLIC_REST_ISSUER)
    .setAudience(PUBLIC_REST_AUDIENCE)
    .sign(encodeSigningKey(signingKey));
}

export function extractBearerToken(req: Pick<Request, "headers">): string | null {
  const raw = req.headers.authorization;
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,4096})$/.exec(raw.trim());
  return match ? match[1] : null;
}

export async function verifyPublicRestBearerToken(
  token: string | null | undefined,
  signingKey: string,
  options?: {
    now?: Date;
    isRevoked?: (jti: string) => boolean | Promise<boolean>;
  },
): Promise<PublicRestBearerClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, encodeSigningKey(signingKey), {
      algorithms: ["HS256"],
      issuer: PUBLIC_REST_ISSUER,
      audience: PUBLIC_REST_AUDIENCE,
      currentDate: options?.now,
    });
    if (payload.kind !== "public_rest_v1") return null;
    const userId = Number(payload.sub);
    const tenantId = payload.tenantId;
    const teamId = payload.teamId ?? null;
    const operationalRole = payload.operationalRole;
    const rawScopes = payload.scopes;
    const jti = payload.jti;
    const exp = payload.exp;

    if (
      !Number.isSafeInteger(userId) || userId <= 0 ||
      typeof tenantId !== "number" || !Number.isSafeInteger(tenantId) || tenantId <= 0 ||
      (teamId !== null && (typeof teamId !== "number" || !Number.isSafeInteger(teamId) || teamId <= 0)) ||
      typeof operationalRole !== "string" || !VALID_ROLES.has(operationalRole) ||
      !Array.isArray(rawScopes) || rawScopes.length === 0 ||
      typeof jti !== "string" || !/^[a-f0-9]{32,128}$/.test(jti) ||
      typeof exp !== "number" || !Number.isSafeInteger(exp)
    ) {
      return null;
    }

    const scopes = rawScopes.filter((s): s is PublicRestScope => typeof s === "string" && VALID_SCOPE_SET.has(s));
    if (scopes.length !== rawScopes.length) return null;

    if (options?.isRevoked && (await options.isRevoked(jti))) return null;

    return {
      userId,
      tenantId,
      teamId,
      operationalRole: operationalRole as PublicRestBearerClaims["operationalRole"],
      scopes,
      jti,
      expiresAt: new Date(exp * 1000),
    };
  } catch {
    return null;
  }
}

export function hasPublicRestScope(
  claims: Pick<PublicRestBearerClaims, "scopes">,
  required: PublicRestScope,
): boolean {
  return claims.scopes.includes(required);
}
