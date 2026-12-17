/**
 * F12 candidate: one MySQL transaction for proof, PKCE redemption and session.
 * Internal laboratory only. Principal is a trusted fixture/server snapshot;
 * live RBAC resolution, TLS, rate limiting and review remain production gates.
 */
import {createHash,createPublicKey,randomBytes,verify} from "node:crypto";
import {eq} from "drizzle-orm";
import {getDb} from "./dbLegacy";
import {mobileRegisteredDevices} from "./mobileDeviceRegistrySchema";
import {mobileDeviceKeys} from "./mobileDeviceKeySchema";
import {mobileAuthorizationCodes} from "./mobileAuthorizationCodeSchema";
import {mobileDeviceProofChallenges} from "./mobileDeviceProofSchema";
import {mobileSessions} from "./mobileSessionSchema";
import {assertRegisteredMobileDevice,hashMobileDeviceIdentifier} from "./mobileDeviceRegistry";
import {canonicalMobilePublicKey} from "./mobileDeviceKeyRegistry";
import {deviceProofCodeHash,deviceProofMessage} from "./mobileDeviceProof";
import {parseMobileProofExchange} from "./mobileProofExchange";
import {resolveMobileLabPrincipal} from "./mobilePrincipalResolver";
import {MOBILE_AUTH_CODE_TTL_MS} from "./mobileAuthCodes";
import {MOBILE_SESSION_TTL_MS} from "./mobileSessionService";
import {validateNativeSessionScope,verifyPkceS256,type NativeAccessRequest} from "./mobileAuthContract";

function deny():never {throw Error("Troca transacional móvel não autorizada.");}
function hash(value:string):string {return createHash("sha256").update(value,"ascii").digest("hex");}

/** Fixed clock supplied by the isolated test caller. Never expose as HTTP input. */
export async function issueAtomicProofBoundLabSession(
  raw:unknown,principal:NativeAccessRequest,now:number,
):Promise<{handle:string;expiresAtMs:number}> {
  const input=parseMobileProofExchange(raw);
  if(!Number.isSafeInteger(now)||now<=0||now>Number.MAX_SAFE_INTEGER-MOBILE_SESSION_TTL_MS||
     typeof principal.deviceId!=="string"||/[^A-Za-z0-9_-]/.test(principal.deviceId))deny();
  const expiresAtMs=now+MOBILE_SESSION_TTL_MS;
  validateNativeSessionScope({userId:principal.userId,organizationId:principal.organizationId,
    teamId:principal.teamId,deviceId:principal.deviceId,issuedAtMs:now,expiresAtMs},principal,now);
  const deviceHash=hashMobileDeviceIdentifier(principal.deviceId);
  const codeHash=deviceProofCodeHash(input.code);
  const nonceHash=hash(input.nonce);
  const db=await getDb();if(!db)deny();
  const result=await db.transaction(async tx=>{
    // Consistent with registry revocation and proof-store locks.
    // Device -> immutable key -> authorization code -> proof.
    const device=(await tx.select().from(mobileRegisteredDevices)
      .where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
    assertRegisteredMobileDevice(device,{deviceHash,userId:principal.userId,
      organizationId:principal.organizationId,teamId:principal.teamId,issuedAtMs:now});
    const key=(await tx.select().from(mobileDeviceKeys)
      .where(eq(mobileDeviceKeys.deviceHash,deviceHash)).limit(1).for("update"))[0];
    const code=(await tx.select().from(mobileAuthorizationCodes)
      .where(eq(mobileAuthorizationCodes.codeHash,codeHash)).limit(1).for("update"))[0];
    const proof=(await tx.select().from(mobileDeviceProofChallenges)
      .where(eq(mobileDeviceProofChallenges.nonceHash,nonceHash)).limit(1).for("update"))[0];
    if(!device||!key||!code||!proof||key.enrolledAtMs<device.registeredAtMs||
      key.enrolledAtMs>proof.issuedAtMs||
      code.deviceHash!==deviceHash||proof.deviceHash!==deviceHash||proof.codeHash!==codeHash||
      code.userId!==principal.userId||proof.userId!==principal.userId||
      code.organizationId!==principal.organizationId||proof.organizationId!==principal.organizationId||
      code.teamId!==principal.teamId||proof.teamId!==principal.teamId||
      code.consumedAtMs!==null||code.revokedAtMs!==null||proof.consumedAtMs!==null||
      code.issuedAtMs<device.registeredAtMs||code.issuedAtMs>proof.issuedAtMs||
      proof.issuedAtMs>now||code.expiresAtMs<=now||proof.expiresAtMs<=now||
      proof.expiresAtMs>code.expiresAtMs||
      code.expiresAtMs-code.issuedAtMs!==MOBILE_AUTH_CODE_TTL_MS)return null;

    // A failed credential check for the exact locked grant burns both items.
    // Return null instead of throwing to commit this terminal denial.
    let accepted=false;
    try {
      const approved=canonicalMobilePublicKey(key.publicKeySpki);
      const signature=Buffer.from(input.signature,"base64url");
      const message=deviceProofMessage({nonce:input.nonce,deviceHash,codeHash,
        userId:proof.userId,organizationId:proof.organizationId,teamId:proof.teamId,
        issuedAtMs:proof.issuedAtMs,expiresAtMs:proof.expiresAtMs});
      accepted=approved.keyHash===key.keyHash&&signature.toString("base64url")===input.signature&&
        code.clientId===input.clientId&&code.redirectUri===input.redirectUri&&
        verifyPkceS256(input.codeVerifier,code.codeChallenge)&&
        verify("sha256",message,{key:createPublicKey({key:Buffer.from(approved.publicKeySpki,"base64url"),
          format:"der",type:"spki"}),dsaEncoding:"der"},signature);
    } catch { accepted=false; }
    await tx.update(mobileDeviceProofChallenges).set({consumedAtMs:now})
      .where(eq(mobileDeviceProofChallenges.nonceHash,nonceHash));
    await tx.update(mobileAuthorizationCodes).set({consumedAtMs:now})
      .where(eq(mobileAuthorizationCodes.codeHash,codeHash));
    if(!accepted)return null;
    const handle=randomBytes(32).toString("base64url");
    await tx.insert(mobileSessions).values({sessionHash:hash(handle),deviceHash,
      userId:principal.userId,organizationId:principal.organizationId,teamId:principal.teamId,
      issuedAtMs:now,expiresAtMs,revokedAtMs:null});
    return {handle,expiresAtMs};
  });
  if(!result)deny();
  return result;
}

/**
 * Candidate boundary for a future system-browser authorization flow.
 * trustedUserId is supplied by verified server authentication, NEVER parsed
 * from the native request. The permission snapshot is freshly resolved but
 * not locked jointly with session issuance; operational use remains blocked.
 */
export async function issueResolvedAtomicLabSession(
  raw:unknown,trustedUserId:number,organizationId:number,deviceId:string,
):Promise<{handle:string;expiresAtMs:number}> {
  const input=parseMobileProofExchange(raw);
  const principal=await resolveMobileLabPrincipal(trustedUserId,organizationId,deviceId);
  return issueAtomicProofBoundLabSession(input,principal,Date.now());
}
