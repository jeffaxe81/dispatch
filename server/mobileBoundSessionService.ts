/**
 * Proof-bound PKCE exchange and one-time handle rotation for a future
 * privileged native endpoint. No HTTP router uses these functions.
 * The principal must be freshly loaded from Central DB RBAC, not request JSON.
 */
import {createHash,randomBytes} from "node:crypto";
import {pkceS256Challenge,type NativeAccessRequest} from "./mobileAuthContract";
import type {MobileCodeStore} from "./mobileAuthCodes";
import {assertMobileDeviceProof,type MobileDeviceProof} from "./mobileDeviceProof";
import {issueSessionAfterCodeRedemption,verifyMobileSession,type MobileSessionRow,type MobileSessionStore} from "./mobileSessionService";

export interface MobileSessionRotationStore extends MobileSessionStore {
  /** Atomic old-handle retirement and insertion under the device lock.
   * Revoke by any previously retired family handle must revoke its successor.
   */
  rotate(oldHash:string,replacement:MobileSessionRow,now:number):Promise<void>;
}
type Exchange={code:string;codeVerifier:string;clientId:string;redirectUri:string};
const hash=(value:string)=>createHash("sha256").update(value,"ascii").digest("hex");
export async function exchangeMobileCodeWithDeviceProof(codes:MobileCodeStore,sessions:MobileSessionStore,
  input:Exchange,principal:NativeAccessRequest,proof:MobileDeviceProof,now=Date.now()){
  // Wrong-key proofs fail before consuming code. The actual redemption still
  // validates the stored PKCE challenge, client, redirect and live RBAC.
  assertMobileDeviceProof("pkce-exchange",input.code,principal,pkceS256Challenge(input.codeVerifier),proof);
  return issueSessionAfterCodeRedemption(codes,sessions,input,principal,now);
}
export async function rotateMobileSessionWithDeviceProof(sessions:MobileSessionRotationStore,
  handle:string,principal:NativeAccessRequest,proof:MobileDeviceProof,now=Date.now()){
  assertMobileDeviceProof("session-rotate",handle,principal,"-",proof);
  const binding=await verifyMobileSession(sessions,handle,principal,now);
  const replacement=randomBytes(32).toString("base64url");
  await sessions.rotate(hash(handle),{
    sessionHash:hash(replacement),deviceHash:hash(principal.deviceId),
    userId:binding.userId,organizationId:binding.organizationId,teamId:binding.teamId,
    issuedAtMs:now,expiresAtMs:binding.expiresAtMs,revokedAtMs:null,
  },now);
  return {handle:replacement,expiresAtMs:binding.expiresAtMs};
}
