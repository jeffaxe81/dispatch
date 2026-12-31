import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { SignJWT, jwtVerify } from "jose";
import { and, eq, sql } from "drizzle-orm";
import type { Request } from "express";
import { COOKIE_NAME } from "@shared/const";
import { users, type User } from "../drizzle/schema";
import {
  isLocalAuthSessionActive,
  registerLocalAuthSession,
  revokeLocalAuthSession,
  type LocalSessionIdentity,
} from "./localAuthSessions";
import { getDb } from "./db";
import { ENV } from "./_core/env";

const scrypt = promisify(scryptCallback);
const LOCAL_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = MAX_FAILED_LOGIN_ATTEMPTS;
const LOCKOUT_MS = LOGIN_LOCKOUT_MS;

export function isLoginTemporarilyLocked(lockedUntil: Date | null | undefined, now = new Date()): boolean {
  return Boolean(
    lockedUntil instanceof Date &&
    Number.isFinite(lockedUntil.getTime()) &&
    Number.isFinite(now.getTime()) &&
    lockedUntil.getTime() > now.getTime(),
  );
}

type LocalSession = { userId: number; kind: "local" } & LocalSessionIdentity;

function sessionKey() {
  return new TextEncoder().encode(ENV.cookieSecret);
}

export function normalizeUsername(username: string) {
  return username.trim().toLowerCase();
}

export function validateLocalPassword(password: string) {
  return password.length >= 12 && password.length <= 256;
}

export async function hashLocalPassword(password: string, salt = randomBytes(16).toString("base64url")) {
  if (!validateLocalPassword(password)) throw new Error("A senha deve ter entre 12 e 256 caracteres.");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("base64url")}`;
}

export async function verifyLocalPassword(password: string, encoded: string) {
  if (!validateLocalPassword(password)) return false;
  const [algorithm, salt, digest, ...extra] = encoded.split("$");
  if (algorithm !== "scrypt" || !salt || !digest || extra.length !== 0) return false;
  const expected = Buffer.from(digest, "base64url");
  if (expected.length !== 64 || expected.toString("base64url") !== digest) return false;
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return timingSafeEqual(expected, derived);
}

export function nextLoginFailure(currentAttempts: number, now = new Date()) {
  const failedLoginAttempts = currentAttempts + 1;
  return {
    failedLoginAttempts,
    lockedUntil: failedLoginAttempts >= MAX_FAILED_ATTEMPTS ? new Date(now.getTime() + LOCKOUT_MS) : null,
  };
}

export async function createLocalSessionToken(userId: number, expectedPasswordHash: string) {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Usuário inválido.");
  if (typeof expectedPasswordHash !== "string" || expectedPasswordHash.length === 0)
    throw new Error("Credenciais de sessão inválidas.");
  const now = Math.floor(Date.now() / 1000);
  const expiry = now + Math.floor(LOCAL_SESSION_TTL_MS / 1000);
  const jti = randomBytes(32).toString("hex");
  const identity: LocalSessionIdentity = { userId, jti, expiresAt: new Date(expiry * 1000) };
  const token = await new SignJWT({ userId, kind: "local" satisfies LocalSession["kind"] })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setJti(jti)
    .setIssuedAt(now)
    .setExpirationTime(expiry)
    .setIssuer("axe-dispatch-local")
    .setAudience("axe-dispatch")
    .sign(sessionKey());
  // Durable allowlist first. A failed write cannot create a usable cookie.
  await registerLocalAuthSession(identity, expectedPasswordHash);
  return token;
}

export async function verifyLocalSessionToken(token: string | undefined | null): Promise<LocalSession | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, sessionKey(), { algorithms: ["HS256"], issuer: "axe-dispatch-local", audience: "axe-dispatch" });
    if (payload.kind !== "local" || typeof payload.userId !== "number" ||
        !Number.isSafeInteger(payload.userId) || payload.userId <= 0 ||
        typeof payload.jti !== "string" || !/^[a-f0-9]{64}$/.test(payload.jti) ||
        typeof payload.exp !== "number" || !Number.isSafeInteger(payload.exp)) return null;
    return {
      kind: "local",
      userId: payload.userId,
      jti: payload.jti,
      expiresAt: new Date(payload.exp * 1000),
    };
  } catch {
    return null;
  }
}

function getCookie(req: Request, name: string) {
  const raw = req.headers.cookie ?? "";
  return raw.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** Decode an already authenticated HTTP request for a guarded write transaction. */
export async function requireOperationalSessionIdentity(req: Request, actorUserId: number): Promise<LocalSessionIdentity> {
  const identity = await verifyLocalSessionToken(getCookie(req, COOKIE_NAME));
  if (!identity || identity.userId !== actorUserId)
    throw new Error("Sessão de operação inválida. Entre novamente.");
  return identity;
}

/** No success is returned for a signed session if revocation persistence fails. */
export async function revokeLocalSessionFromRequest(req: Request): Promise<void> {
  const session = await verifyLocalSessionToken(getCookie(req, COOKIE_NAME));
  if (!session) return; // Already absent, invalid or expired: safe/idempotent.
  await revokeLocalAuthSession(session);
}

export async function authenticateLocalRequest(req: Request): Promise<User | null> {
  const session = await verifyLocalSessionToken(getCookie(req, COOKIE_NAME));
  if (!session) return null; // Older tokens without jti require a fresh login.
  // Check durable shared revocation BEFORE loading the operational user.
  if (!(await isLocalAuthSessionActive(session))) return null;
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const user = (await db.select().from(users).where(eq(users.id, session.userId)).limit(1))[0];
  return user?.active ? user : null;
}

export async function loginWithLocalCredentials(input: { username: string; password: string }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const username = normalizeUsername(input.username);
  const user = (await db.select().from(users).where(eq(users.username, username)).limit(1))[0];
  const invalidCredentials = new Error("Usuário ou senha inválidos.");
  if (!user || !user.active || !user.passwordHash) throw invalidCredentials;
  if (user.lockedUntil && user.lockedUntil > new Date()) throw new Error("Acesso temporariamente bloqueado. Tente novamente mais tarde.");
  if (!(await verifyLocalPassword(input.password, user.passwordHash))) {
    // Evaluate the threshold against the current database row, not a stale read.
    // MySQL evaluates single-table assignments left to right: set the lock first.
    await db.update(users).set({
      lockedUntil: sql`CASE WHEN ${users.failedLoginAttempts} + 1 >= ${MAX_FAILED_ATTEMPTS} THEN GREATEST(COALESCE(${users.lockedUntil}, CURRENT_TIMESTAMP), DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE)) ELSE ${users.lockedUntil} END`,
      failedLoginAttempts: sql`LEAST(${users.failedLoginAttempts} + 1, ${MAX_FAILED_ATTEMPTS})`,
    }).where(and(
      eq(users.id, user.id),
      eq(users.passwordHash, user.passwordHash),
      eq(users.active, true),
      sql`(${users.lockedUntil} IS NULL OR ${users.lockedUntil} <= CURRENT_TIMESTAMP)`,
    ));
    throw invalidCredentials;
  }
  const [updated] = await db.update(users)
    .set({ failedLoginAttempts: 0, lockedUntil: null, lastSignedIn: new Date() })
    .where(and(
      eq(users.id, user.id),
      eq(users.active, true),
      eq(users.passwordHash, user.passwordHash),
      sql`(${users.lockedUntil} IS NULL OR ${users.lockedUntil} <= CURRENT_TIMESTAMP)`,
    ));
  if (updated.affectedRows !== 1) throw invalidCredentials;
  return user;
}

export async function ensureLocalAdministrator() {
  if (!ENV.localAdminUsername || !ENV.localAdminPassword) return;
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const username = normalizeUsername(ENV.localAdminUsername);
  const existing = (await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1))[0];
  if (existing) return;
  const passwordHash = await hashLocalPassword(ENV.localAdminPassword);
  await db.insert(users).values({
    openId: `local:${username}`,
    username,
    passwordHash,
    name: username,
    loginMethod: "local_password",
    role: "admin",
    operationalRole: "administrador",
    active: true,
  });
  console.log("[LocalAuth] Administrador inicial criado.");
}
