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
const STATE_RE = /^[A-Za-z0-9_-]{32,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_RE = /^[A-Za-z0-9._~-]{32,256}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{16,128}$/;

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

// Match the native Java raw URI contract. Do not let WHATWG URL
// canonicalization accept an alternate port, host case, dot segment or key.
const ENDPOINT = /^https:\/\/([a-z0-9]+(?:[.-][a-z0-9]+)*)(\/[^?#]*)?$/;
function isIpv4Hostname(hostname: string) {
  const parts = hostname.split(".");
  return parts.length === 4 && parts.every(part => /^\d+$/.test(part) && Number(part) <= 255);
}
function secureEndpoint(uri:string,issuer:boolean):URL {
  if(typeof uri!=="string"||uri.length>512) return deny();
  const match=ENDPOINT.exec(uri);
  if(!match||match[0]!==uri||!match[1].includes(".")||match[1].startsWith("127.")||
     isIpv4Hostname(match[1])) return deny();
  const path=match[2]??"";
  if(issuer ? path!=="" : !/^\/[A-Za-z0-9/_-]+$/.test(path)||path.includes("//")) return deny();
  let url:URL;
  try{url=new URL(uri);}catch{return deny();}
  if(url.hostname!==match[1]||url.origin!=="https://"+match[1]||
     (!issuer&&url.href!==uri))return deny();
  return url;
}
function secureRedirect(uri:string):URL {return secureEndpoint(uri,false);}
function secureIssuer(uri:string):string {return secureEndpoint(uri,true).origin;}

// TypeScript types are not runtime input validation; reject coercion and partial matches.
function matchesText(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function exactEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** RFC 7636 S256 challenge, with an RFC 7636-compatible verifier. */
export function pkceS256Challenge(verifier: string): string {
  if (!matchesText(VERIFIER_RE, verifier)) return deny();
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!matchesText(VERIFIER_RE, verifier) || !matchesText(CHALLENGE_RE, challenge)) return false;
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
  if (config.enabled !== true || typeof config.clientId!=="string" ||
      !matchesText(/^[A-Za-z0-9._-]{1,128}$/, config.clientId) ||
      typeof input.clientId!=="string" || !exactEqual(input.clientId, config.clientId))
    return deny();
  const registered = secureRedirect(config.redirectUri);
  if (input.redirectUri !== registered.href) return deny();
  secureIssuer(config.issuer);
  if (input.responseType !== "code" || input.codeChallengeMethod !== "S256" ||
      !matchesText(CHALLENGE_RE, input.codeChallenge) || !matchesText(STATE_RE, input.state)) return deny();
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
  secureRedirect(expected.redirectUri);
  const issuer=secureIssuer(expected.issuer);
  if(typeof callbackUri!=="string"||callbackUri.length>4096||/[\r\n#]/.test(callbackUri)||
     !callbackUri.startsWith(expected.redirectUri+"?")||!matchesText(STATE_RE, expected.state))return deny();
  const raw=callbackUri.slice(expected.redirectUri.length+1).split("&");
  if(raw.length!==3)return deny();
  const params=new Map<string,string>();
  for(const pair of raw){
    const n=pair.indexOf("=");
    if(n<1||pair.indexOf("=",n+1)>=0)return deny();
    const name=pair.slice(0,n),value=pair.slice(n+1);
    if(!["code","state","iss"].includes(name)||params.has(name)||!value||value.includes("+"))return deny();
    let decoded:string;
    try{decoded=decodeURIComponent(value);}catch{return deny();}
    if(!/^[\x21-\x7e]+$/.test(decoded))return deny();
    params.set(name,decoded);
  }
  const state=params.get("state")??"",code=params.get("code")??"",actualIssuer=params.get("iss")??"";
  if(!matchesText(STATE_RE, state)||!exactEqual(state,expected.state)||!matchesText(CODE_RE, code)||
     !exactEqual(actualIssuer,issuer))return deny();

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
      !positiveSafe(binding.teamId) || !matchesText(DEVICE_RE, binding.deviceId) ||
      !Number.isSafeInteger(binding.issuedAtMs) || binding.issuedAtMs < 0 ||
      !Number.isSafeInteger(binding.expiresAtMs) ||
      !Number.isSafeInteger(now) ||
      binding.issuedAtMs > now || binding.expiresAtMs <= now ||
      binding.expiresAtMs - binding.issuedAtMs > 15 * 60_000 ||
      !positiveSafe(request.userId) || !positiveSafe(request.organizationId) ||
      !positiveSafe(request.teamId) || !matchesText(DEVICE_RE, request.deviceId) ||
      request.userActive !== true || request.role !== "agente" ||
      request.serverAuthorizesOrganization !== true || request.serverAuthorizesTeam !== true ||
      binding.userId !== request.userId ||
      binding.organizationId !== request.organizationId ||
      binding.teamId !== request.teamId ||
      !exactEqual(binding.deviceId, request.deviceId)) return deny();
}
