/** Candidate internal exchange composition only. No HTTP route, transport or
 * operational authorization. Final deployment requires atomic proof/session
 * binding and DB-backed principal resolution at the operation boundary.
 */
import { type NativeAccessRequest } from "./mobileAuthContract";
import { deviceProofCodeHash, verifyAndConsumeDeviceProof, type DeviceProofStore } from "./mobileDeviceProof";
import { hashMobileDeviceIdentifier, type MobileDeviceScope } from "./mobileDeviceRegistry";
import { loadApprovedMobileKey } from "./mobileDeviceKeyRegistry";
import { type MobileCodeStore } from "./mobileAuthCodes";
import { issueSessionAfterCodeRedemption, type MobileSessionStore } from "./mobileSessionService";

type Exchange = { code:string; codeVerifier:string; clientId:string; redirectUri:string; nonce:string; signature:string };
function deny(): never { throw Error("Troca de autorização móvel inválida."); }
/** Validate the untrusted request envelope without accepting any client RBAC flags.
 * Endpoint routing, TLS, limits and rate control are explicitly out of scope.
 */
export function parseMobileProofExchange(raw:unknown):Exchange {
  if(!raw || typeof raw!=="object" || Array.isArray(raw))deny();
  const fields=raw as Record<string,unknown>;
  if(Object.keys(fields).sort().join(",")!=="clientId,code,codeVerifier,nonce,redirectUri,signature")deny();
  const {code,codeVerifier,clientId,redirectUri,nonce,signature}=fields;
  if(typeof code!=="string" || typeof nonce!=="string" || typeof codeVerifier!=="string" ||
     typeof clientId!=="string" || typeof redirectUri!=="string" || typeof signature!=="string" ||
     code.length!==43 || nonce.length!==43 || codeVerifier.length<43 || codeVerifier.length>128 ||
     !/^[A-Za-z0-9._~-]+$/.test(codeVerifier) || /[^A-Za-z0-9._~-]/.test(codeVerifier) ||
     !clientId || clientId.length>100 || !redirectUri || redirectUri.length>512 ||
     !signature || signature.length>128 || /[^A-Za-z0-9_-]/.test(signature))deny();
  deviceProofCodeHash(code); deviceProofCodeHash(nonce);
  return {code,codeVerifier,clientId,redirectUri,nonce,signature};
}
/** Isolated composition: proof is spent before code redemption; failures
 * never restore the challenge. The stores independently lock device rows.
 * Not an atomic combined transaction; do not register in production routes.
 */
export async function issueProofBoundLabSession(
  proofs:DeviceProofStore,codes:MobileCodeStore,sessions:MobileSessionStore,
  raw:unknown,principal:NativeAccessRequest,now:number,
):Promise<{handle:string;expiresAtMs:number}> {
  const input=parseMobileProofExchange(raw);
  if(principal.userActive!==true || principal.role!=="agente" ||
     principal.serverAuthorizesOrganization!==true || principal.serverAuthorizesTeam!==true)deny();
  const scope:MobileDeviceScope={deviceHash:hashMobileDeviceIdentifier(principal.deviceId),
    userId:principal.userId,organizationId:principal.organizationId,teamId:principal.teamId,issuedAtMs:now};
  const approved=await loadApprovedMobileKey(scope);
  await verifyAndConsumeDeviceProof(proofs,input.nonce,input.signature,
    {...scope,codeHash:deviceProofCodeHash(input.code)},approved,now);
  // Re-check server key/device before the existing PKCE and session adapters.
  const current=await loadApprovedMobileKey(scope);
  if(current.publicKeySpki!==approved.publicKeySpki)deny();
  return issueSessionAfterCodeRedemption(codes,sessions,input,principal,now);
}
