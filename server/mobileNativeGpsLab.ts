/** CI-only native GPS write candidate. Never mount as a production route.
 * Synthetic principals are provided by the isolated harness. Device/session
 * revocation and current user/team/organization state are locked with the write.
 * Live RBAC, consent, device attestation and production rate limits remain release gates.
 */
import {createHash} from "node:crypto";
import {and,desc,eq} from "drizzle-orm";
import {users,teams,organizations,teamLocations,auditLogs} from "../drizzle/schema";
import {getDb} from "./dbLegacy";
import {mobileRegisteredDevices} from "./mobileDeviceRegistrySchema";
import {mobileSessions} from "./mobileSessionSchema";
import {mobileGpsReceipts} from "./mobileGpsReceiptSchema";
import {assertRegisteredMobileDevice,hashMobileDeviceIdentifier} from "./mobileDeviceRegistry";
import {validateNativeSessionScope,type NativeAccessRequest} from "./mobileAuthContract";
import {MOBILE_SESSION_TTL_MS} from "./mobileSessionService";
import {assertAcceptableTeamLocationAccuracy} from "./teamLocationAccuracy";

function deny():never{throw Error("Posição móvel não autorizada.");}
// The pinned four-field Java lab fixture remains compatible, but cannot
// downgrade a session that has already committed a sequenced location.
export async function recordNativeLabPosition(handle:string,principal:NativeAccessRequest,raw:unknown,now:number){
  return writeNativeLabPosition(handle,principal,raw,now,false);
}

/** Strict sequenced GPS contract, internal to the isolated MySQL lab.
 * A future operational path must require this contract, not the legacy fixture.
 */
export async function recordSequencedNativeLabPosition(handle:string,principal:NativeAccessRequest,raw:unknown,now:number){
  return writeNativeLabPosition(handle,principal,raw,now,true);
}

async function writeNativeLabPosition(handle:string,principal:NativeAccessRequest,raw:unknown,now:number,sequenced:boolean){
  const url=new URL(process.env.DATABASE_URL??"mysql://invalid.invalid");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||
    process.env.MOBILE_AUTH_MYSQL_SMOKE!=="1"||url.protocol!=="mysql:"||
    !["127.0.0.1","localhost","[::1]"].includes(url.hostname)||
    url.pathname!=="/dispatch_mobile_auth_ci"||url.username!=="mobile_auth_ci")deny();
  if(typeof handle!=="string"||handle.length!==43||/[^A-Za-z0-9_-]/.test(handle)||
    Buffer.from(handle,"base64url").toString("base64url")!==handle||
    !Number.isSafeInteger(now)||now<=0)deny();
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||
    Object.keys(raw).sort().join(",")!==(sequenced?
      "accuracyMeters,capturedAtMs,idempotencyKey,latitude,longitude,sequence":
      "accuracyMeters,capturedAtMs,latitude,longitude"))deny();
  const {latitude,longitude,accuracyMeters,capturedAtMs,sequence,idempotencyKey}=raw as Record<string,unknown>;
  let receiptInput:{sequenceNo:number;key:string}|null=null;
  if(sequenced){
    if(typeof sequence!=="number"||!Number.isSafeInteger(sequence)||sequence<1||sequence>2147483647||
      typeof idempotencyKey!=="string"||idempotencyKey.length!==43||/[^A-Za-z0-9_-]/.test(idempotencyKey)||
      Buffer.from(idempotencyKey,"base64url").toString("base64url")!==idempotencyKey)deny();
    receiptInput={sequenceNo:sequence,key:idempotencyKey};
  }
  if(typeof latitude!=="number"||!Number.isFinite(latitude)||Math.abs(latitude)>90||
    typeof longitude!=="number"||!Number.isFinite(longitude)||Math.abs(longitude)>180||
    typeof accuracyMeters!=="number"||typeof capturedAtMs!=="number"||
    !Number.isSafeInteger(capturedAtMs)||capturedAtMs<=0||capturedAtMs>now||(!sequenced&&now-capturedAtMs>30_000))deny();
  assertAcceptableTeamLocationAccuracy(accuracyMeters);
  const deviceHash=hashMobileDeviceIdentifier(principal.deviceId);
  const sessionHash=createHash("sha256").update(handle,"ascii").digest("hex");
  const db=await getDb();if(!db)deny();
  return db.transaction(async tx=>{
    const device=(await tx.select().from(mobileRegisteredDevices)
      .where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
    const session=(await tx.select().from(mobileSessions)
      .where(eq(mobileSessions.sessionHash,sessionHash)).limit(1).for("update"))[0];
    if(!session||session.deviceHash!==deviceHash||session.revokedAtMs!==null||
      session.expiresAtMs-session.issuedAtMs!==MOBILE_SESSION_TTL_MS||capturedAtMs<session.issuedAtMs)deny();
    assertRegisteredMobileDevice(device,{deviceHash,userId:principal.userId,
      organizationId:principal.organizationId,teamId:principal.teamId,issuedAtMs:session.issuedAtMs});
    validateNativeSessionScope({userId:session.userId,organizationId:session.organizationId,
      teamId:session.teamId,deviceId:principal.deviceId,issuedAtMs:session.issuedAtMs,
      expiresAtMs:session.expiresAtMs},principal,now);
    const team=(await tx.select().from(teams).where(and(eq(teams.id,session.teamId),
      eq(teams.organizationId,session.organizationId),eq(teams.active,true))).limit(1).for("update"))[0];
    const org=(await tx.select({id:organizations.id}).from(organizations)
      .where(and(eq(organizations.id,session.organizationId),eq(organizations.active,true))).limit(1).for("update"))[0];
    const user=(await tx.select({id:users.id}).from(users).where(and(eq(users.id,session.userId),
      eq(users.teamId,session.teamId),eq(users.active,true),eq(users.operationalRole,"agente"))).limit(1).for("update"))[0];
    if(!team||!org||!user)deny();

    // The existing session/device/team locks serialize acceptance in this
    // scope across processes. All receipt queries follow the same lock order.
    const scope=and(eq(mobileGpsReceipts.sessionHash,sessionHash),
      eq(mobileGpsReceipts.deviceHash,deviceHash),
      eq(mobileGpsReceipts.organizationId,session.organizationId),
      eq(mobileGpsReceipts.teamId,session.teamId));
    const latest=(await tx.select({sequenceNo:mobileGpsReceipts.sequenceNo}).from(mobileGpsReceipts)
      .where(scope).orderBy(desc(mobileGpsReceipts.sequenceNo)).limit(1).for("update"))[0];
    let receipt:typeof mobileGpsReceipts.$inferInsert|null=null;
    if(receiptInput){
      const {sequenceNo,key}=receiptInput;
      const idempotencyHash=createHash("sha256").update(JSON.stringify([sessionHash,deviceHash,
        session.organizationId,session.teamId,key])).digest("hex");
      const payloadHash=createHash("sha256").update(JSON.stringify([idempotencyHash,sequenceNo,
        capturedAtMs,latitude,longitude,accuracyMeters])).digest("hex");
      const existing=(await tx.select().from(mobileGpsReceipts)
        .where(and(scope,eq(mobileGpsReceipts.idempotencyHash,idempotencyHash))).limit(1).for("update"))[0];
      if(existing){
        // Lost ACK: exact retry is successful without rewriting location or
        // audit. Authorization, revocation and expiry were checked above.
        if(existing.sequenceNo!==sequenceNo||existing.payloadHash!==payloadHash||
          existing.expiresAtMs!==session.expiresAtMs)deny();
        return {success:true as const};
      }
      // Allow gaps in the sequence (e.g. lost samples), never regress it.
      // Capture freshness applies to new writes, not exact committed ACKs.
      if((latest&&sequenceNo<=latest.sequenceNo)||now-capturedAtMs>30_000)deny();
      receipt={sessionHash,deviceHash,organizationId:session.organizationId,teamId:session.teamId,
        sequenceNo,idempotencyHash,payloadHash,expiresAtMs:session.expiresAtMs};
    }else if(latest)deny();
    // Reject stale or replayed fixes while the team row is locked.
    // MySQL TIMESTAMP columns have second precision. Compare and persist at
    // that precision to prevent duplicate writes within a truncated second.
    const capturedAt=new Date(Math.floor(capturedAtMs/1000)*1000);
    // Match the native volatile 20-second attempt cadence, but enforce it
    // durably against accepted locations under the team lock, including
    // concurrent devices and process restarts. No public route is enabled.
    if(team.lastLocationAt&&capturedAt.getTime()-team.lastLocationAt.getTime()<20_000)deny();
    await tx.insert(teamLocations).values({teamId:session.teamId,userId:session.userId,
      latitude:latitude.toFixed(7),longitude:longitude.toFixed(7),accuracyMeters:accuracyMeters.toFixed(2),capturedAt});
    await tx.update(teams).set({lastLatitude:latitude.toFixed(7),lastLongitude:longitude.toFixed(7),
      lastLocationAt:capturedAt}).where(eq(teams.id,session.teamId));
    await tx.insert(auditLogs).values({resourceType:"team",resourceId:session.teamId,action:"location_received",
      actorUserId:session.userId,beforeData:null,afterData:{locationStored:true,capturedAt:capturedAt.toISOString()}});
    // The receipt, history, team watermark and audit commit or roll back together.
    if(receipt)await tx.insert(mobileGpsReceipts).values(receipt);
    return {success:true as const};
  });
}
