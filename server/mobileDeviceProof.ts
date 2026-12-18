/**
 * Native-only prototype proof-of-possession contract.
 * The administrator approves deviceId = base64url(SHA-256(canonical EC SPKI)).
 * A caller-supplied public key is never trusted merely because it is supplied:
 * the fingerprint must match the registered principal identifier.
 * The credential is a server-issued single-use code or a replaceable handle.
 * This is not Android hardware attestation, a public endpoint or a bearer API.
 */
import {createHash,createPublicKey,timingSafeEqual,verify} from "node:crypto";
import type {NativeAccessRequest} from "./mobileAuthContract";

export type MobileDeviceProof={publicKeySpki:string;signature:string};
export type MobileProofOperation="pkce-exchange"|"session-rotate"|"session-revoke";
const FINGERPRINT=/^[A-Za-z0-9_-]{43}$/;
function deny():never {throw new Error("Prova criptográfica de dispositivo inválida.");}
function b64(value:string,max:number):Buffer {
  if(typeof value!=="string"||!value||value.length>max||!/^[A-Za-z0-9_-]+$/.test(value))deny();
  const decoded=Buffer.from(value,"base64url");
  if(decoded.toString("base64url")!==value)deny();
  return decoded;
}
function hash(value:Buffer|string):Buffer {return createHash("sha256").update(value).digest();}
function match(a:string,b:string):boolean {
  const x=Buffer.from(a,"utf8"),y=Buffer.from(b,"utf8");
  return x.length===y.length&&timingSafeEqual(x,y);
}
export function mobileDeviceFingerprint(publicKeySpki:string):string {
  const raw=b64(publicKeySpki,160);
  try {
    const key=createPublicKey({key:raw,type:"spki",format:"der"});
    if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1")deny();
    if(!key.export({format:"der",type:"spki"}).equals(raw))deny();
    return hash(raw).toString("base64url");
  } catch {return deny();}
}
/** Shared ASCII wire protocol. All untrusted fields are strictly bounded;
 * the secret itself is never part of the signed message or logs.
 */
type ProofPrincipal=Pick<NativeAccessRequest,"deviceId"|"userId"|"organizationId"|"teamId">;
function deviceProofForDigest(operation:MobileProofOperation,digest:string,
  principal:ProofPrincipal,challenge:string):Buffer {
  const validId=(n:number)=>Number.isSafeInteger(n)&&n>0;
  if((operation!=="pkce-exchange"&&operation!=="session-rotate"&&operation!=="session-revoke")||
     typeof digest!=="string"||!/^[0-9a-f]{64}$/.test(digest)||
     typeof principal.deviceId!=="string"||principal.deviceId.length!==43||!FINGERPRINT.test(principal.deviceId)||
     !validId(principal.userId)||!validId(principal.organizationId)||!validId(principal.teamId)||
     (operation==="pkce-exchange"?(typeof challenge!=="string"||challenge.length!==43||!FINGERPRINT.test(challenge)):challenge!=="-"))deny();
  return Buffer.from(["AXE-DISPATCH-DEVICE-PROOF-V1",operation,principal.deviceId,
    digest,String(principal.userId),String(principal.organizationId),
    String(principal.teamId),challenge].join("\n"),"ascii");
}
export function mobileDeviceProofMessage(operation:MobileProofOperation,credential:string,
  principal:ProofPrincipal,challenge:string):Buffer {
  if(typeof credential!=="string"||credential.length!==43||!FINGERPRINT.test(credential))deny();
  return deviceProofForDigest(operation,hash(credential).toString("hex"),principal,challenge);
}
function assertProofMessage(message:Buffer,principal:ProofPrincipal,proof:MobileDeviceProof):void {
  try {
    if(!proof||!match(mobileDeviceFingerprint(proof.publicKeySpki),principal.deviceId))deny();
    const key=createPublicKey({key:b64(proof.publicKeySpki,160),type:"spki",format:"der"});
    const signature=b64(proof.signature,112);
    if(signature.length<8||signature.length>72||!verify("sha256",message,{key,dsaEncoding:"der"},signature))deny();
  } catch {deny();}
}
export function assertMobileDeviceProof(operation:MobileProofOperation,credential:string,
  principal:ProofPrincipal,challenge:string,proof:MobileDeviceProof):void {
  assertProofMessage(mobileDeviceProofMessage(operation,credential,principal,challenge),principal,proof);
}
// A recovery receipt contains only the digest and the already signed
// destructive proof. No bearer handle is needed after local credential wipe.
// This verifier cannot authorize rotation, exchange or an operational probe.
export function assertMobileRevocationDigestProof(sessionHash:string,principal:ProofPrincipal,proof:MobileDeviceProof):void {
  assertProofMessage(deviceProofForDigest("session-revoke",sessionHash,principal,"-"),principal,proof);
}

export type MobileChallengeOperation="enrollment-confirm"|"session-probe";
export function mobileChallengeProofMessage(operation:MobileChallengeOperation,credential:string,
  principal:Pick<NativeAccessRequest,"deviceId"|"userId"|"organizationId"|"teamId">,nonce:string):Buffer {
  const id=(n:number)=>Number.isSafeInteger(n)&&n>0;
  if(!["enrollment-confirm","session-probe"].includes(operation)||
    b64(credential,43).length!==32||b64(nonce,43).length!==32||
    b64(principal.deviceId,43).length!==32||!id(principal.userId)||!id(principal.organizationId)||!id(principal.teamId))deny();
  return Buffer.from(["AXE-DISPATCH-REQUEST-PROOF-V1",operation,principal.deviceId,
    hash(credential).toString("hex"),hash(nonce).toString("hex"),String(principal.userId),
    String(principal.organizationId),String(principal.teamId)].join("\n"),"ascii");
}
export function assertMobileChallengeProof(operation:MobileChallengeOperation,credential:string,
  principal:NativeAccessRequest,nonce:string,proof:MobileDeviceProof):void {
  try {
    if(!proof||!match(mobileDeviceFingerprint(proof.publicKeySpki),principal.deviceId))deny();
    const key=createPublicKey({key:b64(proof.publicKeySpki,160),type:"spki",format:"der"});
    const signature=b64(proof.signature,112);
    if(signature.length<8||signature.length>72||
      !verify("sha256",mobileChallengeProofMessage(operation,credential,principal,nonce),{key,dsaEncoding:"der"},signature))deny();
  }catch{deny();}
}
