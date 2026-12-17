/**
 * Candidate device-possession contract, OFFLINE ONLY. Not an auth endpoint.
 * A future adapter must load approved key and registry scope from trusted
 * storage, atomically consume the challenge and revalidate authorization.
 */
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { assertRegisteredMobileDevice, type RegisteredMobileDevice } from "./mobileDeviceRegistry";

export const MOBILE_PROOF_TTL_MS = 60_000;
export type DeviceProofScope = {
  deviceHash: string; userId: number; organizationId: number; teamId: number;
  codeHash: string;
};
export type DeviceProofChallenge = DeviceProofScope & {
  nonce: string; issuedAtMs: number; expiresAtMs: number;
};
export type ApprovedDeviceProofKey = {
  registration: RegisteredMobileDevice;
  // SPKI DER, base64url; must originate from administrative enrollment.
  publicKeySpki: string;
};
export interface DeviceProofStore {
  put(challenge: DeviceProofChallenge): Promise<void>;
  /** Consume once, atomically across replicas; never restore on failure. */
  take(nonce: string, now: number): Promise<DeviceProofChallenge | null>;
}
const HASH = /^[0-9a-f]{64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
function deny(): never { throw new Error("Prova de posse móvel não autorizada."); }
function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
function checkScope(scope: DeviceProofScope): void {
  if (typeof scope.deviceHash !== "string" || scope.deviceHash.length !== 64 ||
      !HASH.test(scope.deviceHash) || typeof scope.codeHash !== "string" ||
      scope.codeHash.length !== 64 || !HASH.test(scope.codeHash) ||
      !positive(scope.userId) || !positive(scope.organizationId) || !positive(scope.teamId)) deny();
}
function decode(value: string, max: number): Buffer {
  if (typeof value !== "string" || !value.length || value.length > max || !B64.test(value)) deny();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) deny();
  return bytes;
}
function checkClock(now: number): void {
  if (!positive(now) || now > Number.MAX_SAFE_INTEGER - MOBILE_PROOF_TTL_MS) deny();
}
function checkNonce(nonce: string): void {
  if (typeof nonce !== "string" || nonce.length !== 43 || decode(nonce, 43).length !== 32) deny();
}
function sameScope(a: DeviceProofScope, b: DeviceProofScope): boolean {
  return a.deviceHash === b.deviceHash && a.codeHash === b.codeHash &&
    a.userId === b.userId && a.organizationId === b.organizationId && a.teamId === b.teamId;
}
/** Fixed ASCII fields and order; Android candidate must sign these exact UTF-8 bytes. */
export function deviceProofMessage(challenge: DeviceProofChallenge): Buffer {
  checkScope(challenge); checkNonce(challenge.nonce); checkClock(challenge.issuedAtMs);
  if (challenge.expiresAtMs !== challenge.issuedAtMs + MOBILE_PROOF_TTL_MS) deny();
  return Buffer.from([
    "AXE-DISPATCH-DEVICE-PROOF-V1", "code-exchange", challenge.nonce,
    challenge.deviceHash, String(challenge.userId), String(challenge.organizationId),
    String(challenge.teamId), challenge.codeHash,
    String(challenge.issuedAtMs), String(challenge.expiresAtMs),
  ].join("\n"), "utf8");
}
export async function issueDeviceProofChallenge(
  store: DeviceProofStore, scope: DeviceProofScope, now = Date.now(),
): Promise<DeviceProofChallenge> {
  checkClock(now); checkScope(scope);
  const challenge = { ...scope, nonce: randomBytes(32).toString("base64url"),
    issuedAtMs: now, expiresAtMs: now + MOBILE_PROOF_TTL_MS };
  await store.put(challenge);
  return challenge;
}
/** Hash of the exact authorization code, not a bearer token. */
export function deviceProofCodeHash(code: string): string {
  checkNonce(code);
  return createHash("sha256").update(code, "ascii").digest("hex");
}
/**
 * A successful result only verifies a signature against the supplied trusted
 * snapshot. It does NOT establish current RBAC, attestation or a session.
 * Production requires a transactional adapter and trusted enrollment.
 */
export async function verifyAndConsumeDeviceProof(
  store: DeviceProofStore, nonce: string, signature: string,
  expected: DeviceProofScope, approved: ApprovedDeviceProofKey, now = Date.now(),
): Promise<void> {
  checkClock(now); checkNonce(nonce); checkScope(expected);
  try {
    const record = await store.take(nonce, now);
    if (!record || record.nonce !== nonce || !sameScope(record, expected) ||
        record.issuedAtMs > now || record.expiresAtMs <= now) deny();
    assertRegisteredMobileDevice(approved.registration, { ...expected, issuedAtMs: record.issuedAtMs });
    const key = createPublicKey({ key: decode(approved.publicKeySpki, 256), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") deny();
    const bytes = decode(signature, 128);
    if (!verify("sha256", deviceProofMessage(record), { key, dsaEncoding: "der" }, bytes)) deny();
  } catch { deny(); }
}
