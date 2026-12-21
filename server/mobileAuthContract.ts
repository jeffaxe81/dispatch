/**
 * Native AXE Despacho authentication security contract, PRE-PRODUCTION ONLY.
 *
 * Pure validators; not wired into tRPC, and do not issue tokens or authorize
 * a request. A separate audited backend implementation, persistent sessions,
 * revocation, tenant checks and Android Keystore integration are mandatory
 * before enabling mobile login.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const MOBILE_AUTH_PROTOCOL_VERSION = 1;
const STATE_RE = /^[A-Za-z0-9_-]{32,128}$(?![\s\S])/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$(?![\s\S])/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$(?![\s\S])/;
const CODE_RE = /^[A-Za-z0-9._~-]{32,256}$(?![\s\S])/;
const DEVICE_RE = /^[A-Za-z0-9_-]{16,128}$(?![\s\S])/;

export type MobileAuthorizationConfiguration = {
  enabled: boolean;
  clientId: string;
  issuer: string;
  redirectUri: string;
};

export type MobileAuthorizationRequest = {
  clientId: string;
  redirectUri: string;
  responseType: "code";
  codeChallengeMethod: "S256";
  codeChallenge: string;
  state: string;
};

export type NativeSessionBinding = {
  userId: number;
  organizationId: number;
  teamId: number;
  deviceId: string;
  issuedAtMs: number;
  expiresAtMs: number;
};

export type NativeAccessRequest = {
  userId: number;
  organizationId: number;
  teamId: number;
  deviceId: string;
  userActive: boolean;
  role: string;
  serverAuthorizesOrganization: boolean;
  serverAuthorizesTeam: boolean;
};

function deny(): never {
  throw new Error("Contrato de autenticação móvel não autorizado.");
}

// Keep the configured endpoints canonical and compatible with the native
// Java callback guard. WHATWG URL alone normalizes untrusted spellings.
const ENDPOINT_HOST_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const REDIRECT_PATH_RE = /^\/[A-Za-z0-9/_-]+$/;
const MAX_ENDPOINT_CHARS = 512;
const MAX_CALLBACK_CHARS = 4096;

function secureEndpoint(uri: string): URL {
  if (typeof uri !== "string" || uri.length > MAX_ENDPOINT_CHARS ||
      uri.includes("?") || uri.includes("#")) return deny();
  let url: URL;
  try { url = new URL(uri); } catch { return deny(); }
  if (url.protocol !== "https:" || !ENDPOINT_HOST_RE.test(url.hostname) ||
      !url.hostname.includes(".") || url.hostname.startsWith("127.") ||
      url.username || url.password || url.search || url.hash || url.port) return deny();
  return url;
}

function secureRedirect(uri: string): URL {
  const url = secureEndpoint(uri);
  if (uri !== url.href || !REDIRECT_PATH_RE.test(url.pathname) ||
      url.pathname.includes("//")) return deny();
  return url;
}

function secureIssuer(uri: string): string {
  const url = secureEndpoint(uri);
  // Register one exact issuer string, with no trailing slash. Do not
  // silently normalize an issuer that Android would compare literally.
  if (uri !== url.origin) return deny();
  return uri;
}

function exactEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** RFC 7636 S256 challenge, with an RFC 7636-compatible verifier. */
export function pkceS256Challenge(verifier: string): string {
  if (typeof verifier !== "string" || !VERIFIER_RE.test(verifier)) return deny();
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (typeof verifier !== "string" || !VERIFIER_RE.test(verifier) ||
      typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) return false;
  return exactEqual(pkceS256Challenge(verifier), challenge);
}

/**
 * A server-side precondition for a *future* authorization-code endpoint.
 * This is not an endpoint and has no effect unless explicitly integrated.
 */
export function validateMobileAuthorizationRequest(
  input: MobileAuthorizationRequest,
  config: MobileAuthorizationConfiguration,
): void {
  if (config.enabled !== true || typeof config.clientId !== "string" ||
      !/^[A-Za-z0-9._-]{1,100}$/.test(config.clientId) ||
      typeof input.clientId !== "string" || !exactEqual(input.clientId, config.clientId))
    return deny();
  const registered = secureRedirect(config.redirectUri);
  if (input.redirectUri !== registered.href) return deny();
  secureIssuer(config.issuer);
  if (input.responseType !== "code" || input.codeChallengeMethod !== "S256" ||
      typeof input.codeChallenge !== "string" || !CHALLENGE_RE.test(input.codeChallenge) ||
      typeof input.state !== "string" || !STATE_RE.test(input.state)) return deny();
}

/**
 * Validates the Android App Link callback envelope only. A valid callback
 * does NOT grant a session; token exchange requires backend/device flow.
 * Require RFC 9207 issuer to prevent authorization-server mix-up.
 */
export function validateMobileCallback(
  callbackUri: string,
  expected: { redirectUri: string; state: string; issuer: string },
): string {
  const redirect = secureRedirect(expected.redirectUri);
  const issuer = secureIssuer(expected.issuer);
  if (typeof callbackUri !== "string" || callbackUri.length > MAX_CALLBACK_CHARS ||
      /[\r\n]/.test(callbackUri) || !callbackUri.startsWith(redirect.href + "?") ||
      callbackUri.includes("#") || typeof expected.state !== "string" ||
      !STATE_RE.test(expected.state)) return deny();

  // Match the raw redirect and parameter names before URL normalization.
  // Reject duplicate, encoded or unknown names and malformed percent escapes.
  const pairs = callbackUri.slice(redirect.href.length + 1).split("&");
  if (pairs.length !== 3) return deny();
  const params = new Map<string, string>();
  for (const pair of pairs) {
    const separator = pair.indexOf("=");
    if (separator <= 0 || pair.indexOf("=", separator + 1) !== -1) return deny();
    const name = pair.slice(0, separator);
    const rawValue = pair.slice(separator + 1);
    if (!["code", "state", "iss"].includes(name) || params.has(name) ||
        !rawValue || rawValue.includes("+")) return deny();
    let value: string;
    try { value = decodeURIComponent(rawValue); } catch { return deny(); }
    if (!value || /[^\x21-\x7e]/.test(value)) return deny();
    params.set(name, value);
  }

  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  const actualIssuer = params.get("iss") ?? "";
  if (!STATE_RE.test(state) || !exactEqual(state, expected.state) ||
      !CODE_RE.test(code) || !exactEqual(actualIssuer, issuer)) return deny();

  return code;
}

function positiveSafe(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * Future per-request authorization precondition. Scope must be re-checked
 * against current DB permissions, never trusted from token claims alone.
 */
export function validateNativeSessionScope(
  binding: NativeSessionBinding,
  request: NativeAccessRequest,
  now = Date.now(),
): void {
  if (!positiveSafe(binding.userId) || !positiveSafe(binding.organizationId) ||
      !positiveSafe(binding.teamId) || typeof binding.deviceId !== "string" || !DEVICE_RE.test(binding.deviceId) ||
      !Number.isSafeInteger(binding.issuedAtMs) || binding.issuedAtMs < 0 ||
      !Number.isSafeInteger(binding.expiresAtMs) ||
      !Number.isSafeInteger(now) ||
      binding.issuedAtMs > now || binding.expiresAtMs <= now ||
      binding.expiresAtMs - binding.issuedAtMs > 15 * 60_000 ||
      !positiveSafe(request.userId) || !positiveSafe(request.organizationId) ||
      !positiveSafe(request.teamId) || typeof request.deviceId !== "string" || !DEVICE_RE.test(request.deviceId) ||
      request.userActive !== true || request.role !== "agente" ||
      request.serverAuthorizesOrganization !== true || request.serverAuthorizesTeam !== true ||
      binding.userId !== request.userId ||
      binding.organizationId !== request.organizationId ||
      binding.teamId !== request.teamId ||
      !exactEqual(binding.deviceId, request.deviceId)) return deny();
}
