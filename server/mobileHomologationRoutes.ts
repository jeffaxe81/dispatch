import express,{type Express,type Request,type Response} from "express";
import {createHash,randomBytes} from "node:crypto";
import {and,eq,isNull,or} from "drizzle-orm";
import {z} from "zod";
import {users,teams} from "../drizzle/schema";
import {getDb} from "./dbLegacy";
import {authenticateLocalRequest,requireOperationalSessionIdentity} from "./localAuth";
import {assertPermission,assertTeamScope,assertSuperAdministrator} from "./accessControl";
import {requireActiveTenant,listAuthorizedTenants} from "./tenantOperational";
import {assertHomologationRouteAccess} from "./qaAccessGate";
import {requireSameOriginTrpcMutation} from "./_core/trpcCsrf";
import {mobileHomologationEnabled,mobileHomologationLoopback} from "./mobileHomologationGate";
import {mobileDeviceEnrollments,mobileRequestNonces} from "./mobileHomologationSchema";
import {mobileRegisteredDevices} from "./mobileDeviceRegistrySchema";
import {mobileAuthorizationCodes} from "./mobileAuthorizationCodeSchema";
import {mobileSessions} from "./mobileSessionSchema";
import {assertRegisteredMobileDevice} from "./mobileDeviceRegistry";
import {revokeRegisteredMobileDeviceInTransaction} from "./mobileDeviceMySqlRegistry";
import {mobileDeviceFingerprint,assertMobileChallengeProof,assertMobileRevocationDigestProof,type MobileDeviceProof} from "./mobileDeviceProof";
import {issueMobileAuthorizationCode} from "./mobileAuthCodes";
import {createMySqlMobileCodeStore} from "./mobileCodeMySqlStore";
import {createMySqlMobileSessionStore} from "./mobileSessionMySqlStore";
import {exchangeMobileCodeWithDeviceProof,rotateMobileSessionWithDeviceProof} from "./mobileBoundSessionService";
import {validateNativeSessionScope,type NativeAccessRequest} from "./mobileAuthContract";
import {lockNativeSessionAuthorization,lockNativeActorRows,lockNativeAdministrativeAuthorization} from "./mobileNativeAuthorizationBoundary";
const hash=(s:string)=>createHash("sha256").update(s,"ascii").digest("hex");
const opaque=()=>randomBytes(32).toString("base64url");
const token=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const publicKeySpki=z.string().min(1).max(160);
const proof=z.object({publicKeySpki,signature:z.string().min(1).max(112)}).strict();
const config={enabled:true,clientId:"axe-despacho-android",issuer:"https://identity.axe.example",redirectUri:"https://app.axe.example/mobile/oauth/callback"};
const codes=createMySqlMobileCodeStore(),sessions=createMySqlMobileSessionStore();
function deny():never{throw new Error("Homologação móvel não autorizada.");}
async function database(){const db=await getDb();if(!db)deny();return db;}
type Scope={userId:number;organizationId:number;teamId:number};
function same(a:Scope,b:Scope){return a.userId===b.userId&&a.organizationId===b.organizationId&&a.teamId===b.teamId;}
async function livePrincipal(scope:Scope,deviceId:string):Promise<NativeAccessRequest>{
  const db=await database();
  const user=(await db.select().from(users).where(eq(users.id,scope.userId)).limit(1))[0];
  const team=(await db.select().from(teams).where(eq(teams.id,scope.teamId)).limit(1))[0];
  if(!user?.active||user.operationalRole!=="agente"||user.teamId!==scope.teamId||
     !team?.active||team.organizationId!==scope.organizationId)deny();
  await assertPermission(user,"occurrences.transition");
  await assertTeamScope(user,scope.teamId,"occurrences.transition",scope.organizationId);
  await assertHomologationRouteAccess(user.id,"incidents.transition");
  if(!(await listAuthorizedTenants(user)).some(t=>t.id===scope.organizationId))deny();
  return {...scope,deviceId,userActive:true,role:"agente",serverAuthorizesOrganization:true,serverAuthorizesTeam:true};
}
async function browser(req:Request){
  const user=await authenticateLocalRequest(req);if(!user)deny();
  const organizationId=await requireActiveTenant(user,req);
  return {user,organizationId};
}
async function agent(req:Request,deviceId:string){
  const {user,organizationId}=await browser(req);if(!user.teamId)deny();
  return livePrincipal({userId:user.id,organizationId,teamId:user.teamId},deviceId);
}
async function approved(p:NativeAccessRequest){
  const db=await database(),deviceHash=hash(p.deviceId);
  const record=(await db.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash)).limit(1))[0];
  if(!record||record.approvedAtMs===null||record.approvedByUserId===null||!same(record,p))deny();
}
async function nativePrincipal(handle:string,key:string,kind:"code"|"session"){
  const db=await database(),deviceId=mobileDeviceFingerprint(key);
  const hint=kind==="code"?(await db.select().from(mobileAuthorizationCodes).where(eq(mobileAuthorizationCodes.codeHash,hash(handle))).limit(1))[0]:
    (await db.select().from(mobileSessions).where(eq(mobileSessions.sessionHash,hash(handle))).limit(1))[0];
  if(!hint||hint.deviceHash!==hash(deviceId))deny();
  const p=await livePrincipal(hint,deviceId);await approved(p);return p;
}
// Lock live user and permission grants before device/session/challenge; the
// device -> session order remains shared with rotation and revocation.
// A probe must not authorize from the unlocked routing hint alone.
async function sessionChallenge(p:NativeAccessRequest,handle:string,operation:
  {kind:"issue"}|{kind:"consume";nonce:string;proof:MobileDeviceProof}){
  const db=await database(),sessionHash=hash(handle),deviceHash=hash(p.deviceId);
  return db.transaction(async tx=>{
    const assertCurrent=await lockNativeSessionAuthorization(tx,p);
    const device=(await tx.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
    const row=(await tx.select().from(mobileSessions).where(eq(mobileSessions.sessionHash,sessionHash)).limit(1).for("update"))[0];
    if(!row||row.revokedAtMs!==null||row.deviceHash!==deviceHash||!same(row,p))deny();
    assertRegisteredMobileDevice(device,row);
    const current=(await tx.select().from(mobileRequestNonces).where(eq(mobileRequestNonces.sessionHash,sessionHash)).limit(1).for("update"))[0];
    // Time may have advanced while any of the preceding locking reads waited.
    const now=Date.now();
    assertCurrent(now);
    validateNativeSessionScope({...row,deviceId:p.deviceId},p,now);
    if(operation.kind==="issue"){
      // A concurrent request must not invalidate an outstanding challenge
      // after its legitimate device received it. The session and nonce locks
      // serialize issuance across replicas. Lost responses may request a new
      // challenge only after this one expires; do not persist plaintext nonces.
      if(current&&current.consumedAtMs===null&&current.expiresAtMs>now)deny();
      const nonce=opaque(),expiresAtMs=Math.min(now+60_000,row.expiresAtMs);
      const values={nonceHash:hash(nonce),issuedAtMs:now,expiresAtMs,consumedAtMs:null};
      if(current)await tx.update(mobileRequestNonces).set(values).where(eq(mobileRequestNonces.sessionHash,sessionHash));
      else await tx.insert(mobileRequestNonces).values({sessionHash,...values});
      return {nonce,expiresAtMs};
    }
    if(!current||current.nonceHash!==hash(operation.nonce)||current.consumedAtMs!==null||
      current.issuedAtMs>now||current.expiresAtMs<=now)deny();
    assertMobileChallengeProof("session-probe",handle,p,operation.nonce,operation.proof);
    // Recheck both credential and proof challenge after crypto verification,
    // immediately before consumption while authorization rows remain locked.
    const verifiedAt=Date.now();
    if(verifiedAt<now||current.expiresAtMs<=verifiedAt)deny();
    assertCurrent(verifiedAt);
    validateNativeSessionScope({...row,deviceId:p.deviceId},p,verifiedAt);
    await tx.update(mobileRequestNonces).set({consumedAtMs:verifiedAt}).where(eq(mobileRequestNonces.sessionHash,sessionHash));
    return {authorized:true,labOnly:true};
  });
}
export function registerMobileHomologationRoutes(app:Express):boolean{
  if(!mobileHomologationEnabled())return false;
  const router=express.Router();
  router.use((req,res,next)=>{
    res.setHeader("Cache-Control","no-store");
    if(!mobileHomologationEnabled()||!mobileHomologationLoopback(req.socket.remoteAddress,req.get("host"),req.headers)){
      res.status(404).json({error:"Not found"});return;
    }next();
  });
  // Bounded process-local admission control for the loopback lab only.
  // A shared durable limiter is required before any production exposure.
  let labRequestBudget = 240;
  let labWindowStart = Date.now();
  router.use((_req,res,next)=>{
    const now=Date.now();
    if(now<labWindowStart||now-labWindowStart>=60_000){
      labWindowStart=now;labRequestBudget=240;
    }
    if(labRequestBudget<=0){
      res.setHeader("Retry-After",String(Math.max(1,Math.ceil((60_000-(now-labWindowStart))/1000))));
      res.status(429).json({error:"Limite de homologação atingido."});return;
    }
    labRequestBudget--;next();
  });
  router.use(express.json({limit:"16kb",strict:true}));
  const route=<T>(path:string,schema:z.ZodType<T>,browserOnly:boolean,fn:(req:Request,input:T)=>Promise<unknown>)=>{
    const handler=async(req:Request,res:Response)=>{
      try{
        if(!browserOnly&&(req.get("cookie")||req.get("origin")||req.get("sec-fetch-site")))deny();
        res.json(await fn(req,schema.parse(req.body)));
      }catch{res.status(403).json({error:"Homologação móvel não autorizada."});}
    };
    if(browserOnly)router.post(path,requireSameOriginTrpcMutation,handler);
    else router.post(path,handler);
  };
  route("/enroll/begin",z.object({publicKeySpki}).strict(),true,async(req,input)=>{
    const deviceId=mobileDeviceFingerprint(input.publicKeySpki),p=await agent(req,deviceId);
    const identity=await requireOperationalSessionIdentity(req,p.userId),db=await database();
    return db.transaction(async tx=>{
      const assertCurrent=await lockNativeSessionAuthorization(tx,p,identity);
      // Lock the identity before taking the enrollment row; never upsert a
      // device that already participated in enrollment or revocation.
      const existing=(await tx.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,hash(deviceId))).limit(1).for("update"))[0];
      if(existing)deny();
      const registered=(await tx.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,hash(deviceId))).limit(1).for("update"))[0];
      if(registered)deny();
      const nonce=opaque(),now=Date.now(),expiresAtMs=now+10*60_000;
      assertCurrent(now);
      await tx.insert(mobileDeviceEnrollments).values({deviceHash:hash(deviceId),nonceHash:hash(nonce),
        userId:p.userId,organizationId:p.organizationId,teamId:p.teamId,issuedAtMs:now,expiresAtMs});
      return {deviceId,nonce,expiresAtMs,userId:p.userId,organizationId:p.organizationId,teamId:p.teamId};
    });
  });
  route("/enroll/confirm",z.object({nonce:token,proof}).strict(),true,async(req,input)=>{
    const p=await agent(req,mobileDeviceFingerprint(input.proof.publicKeySpki)),db=await database();
    const identity=await requireOperationalSessionIdentity(req,p.userId);
    await db.transaction(async tx=>{
      const assertCurrent=await lockNativeSessionAuthorization(tx,p,identity);
      const row=(await tx.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,hash(p.deviceId))).limit(1).for("update"))[0];
      const now=Date.now();
      if(!row||!same(row,p)||row.nonceHash!==hash(input.nonce)||row.provedAtMs!==null||
         row.approvedAtMs!==null||row.issuedAtMs>now||row.expiresAtMs<=now)deny();
      assertMobileChallengeProof("enrollment-confirm",input.nonce,p,input.nonce,input.proof);
      const verifiedAt=Date.now();
      if(verifiedAt<now||row.expiresAtMs<=verifiedAt)deny();
      assertCurrent(verifiedAt);
      await tx.update(mobileDeviceEnrollments).set({provedAtMs:verifiedAt}).where(eq(mobileDeviceEnrollments.deviceHash,row.deviceHash));
    });return {pendingApproval:true};
  });
  route("/enroll/approve",z.object({deviceId:token}).strict(),true,async(req,input)=>{
    const {user,organizationId}=await browser(req);await assertSuperAdministrator(user);
    const db=await database(),deviceHash=hash(input.deviceId);
    const hint=(await db.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash)).limit(1))[0];
    if(!hint||hint.organizationId!==organizationId||hint.userId===user.id)deny();
    const p=await livePrincipal(hint,input.deviceId);
    const identity=await requireOperationalSessionIdentity(req,user.id);
    await db.transaction(async tx=>{
      await lockNativeActorRows(tx,[user.id,p.userId]);
      const assertAdmin=await lockNativeAdministrativeAuthorization(tx,user.id,organizationId,identity);
      const assertAgent=await lockNativeSessionAuthorization(tx,p);
      const row=(await tx.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash)).limit(1).for("update"))[0];
      const registered=(await tx.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
      const now=Date.now();
      if(registered||!row||!same(row,p)||row.provedAtMs===null||row.provedAtMs>now||row.approvedAtMs!==null||row.expiresAtMs<=now)deny();
      assertAdmin(now);assertAgent(now);
      await tx.insert(mobileRegisteredDevices).values({deviceHash,userId:p.userId,organizationId:p.organizationId,
        teamId:p.teamId,registeredAtMs:now,revokedAtMs:null});
      await tx.update(mobileDeviceEnrollments).set({approvedAtMs:now,approvedByUserId:user.id}).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash));
    });return {approved:true};
  });
  const revokeDevices=async(req:Request,deviceIds:string[])=>{
    const {user,organizationId}=await browser(req);await assertSuperAdministrator(user);
    if(deviceIds.length<1||deviceIds.length>8||new Set(deviceIds).size!==deviceIds.length)deny();
    const db=await database(),identity=await requireOperationalSessionIdentity(req,user.id);
    // Bounded set, deterministic hash order across overlapping batches.
    // A missing/foreign device or expired admin grant rolls back EVERY write.
    const hashes=deviceIds.map(hash).sort();
    await db.transaction(async tx=>{
      const assertAdmin=await lockNativeAdministrativeAuthorization(tx,user.id,organizationId,identity);
      // Reserve and validate the entire enrollment set before touching any
      // session rows. A foreign/missing member must not create write
      // amplification or transient revocations while the batch rolls back.
      const lockedEnrollments:{deviceHash:string;row:typeof mobileDeviceEnrollments.$inferSelect}[]=[];
      for(const deviceHash of hashes){
        const row=(await tx.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash)).limit(1).for("update"))[0];
        if(!row||row.organizationId!==organizationId||row.approvedAtMs===null||row.approvedByUserId===null)deny();
        lockedEnrollments.push({deviceHash,row});
      }
      assertAdmin(Date.now());
      for(const {deviceHash,row} of lockedEnrollments){
        await revokeRegisteredMobileDeviceInTransaction(tx,deviceHash,device=>{
          if(!same(device,row))deny();
          const now=Date.now();assertAdmin(now);return now;
        });
      }
      assertAdmin(Date.now());
    });
  };
  route("/enroll/revoke",z.object({deviceId:token}).strict(),true,async(req,input)=>{
    await revokeDevices(req,[input.deviceId]);return {revoked:true};
  });
  route("/enroll/revoke-batch",z.object({deviceIds:z.array(token).min(1).max(8)}).strict(),true,async(req,input)=>{
    await revokeDevices(req,input.deviceIds);return {revoked:true,count:input.deviceIds.length,labOnly:true};
  });
  route("/authorize",z.object({deviceId:token,codeChallenge:token,state:z.string().regex(/^[A-Za-z0-9_-]{32,128}$/)}).strict(),true,async(req,input)=>{
    const p=await agent(req,input.deviceId);await approved(p);
    const browserSession=await requireOperationalSessionIdentity(req,p.userId);
    const result=await issueMobileAuthorizationCode(createMySqlMobileCodeStore(browserSession),{clientId:config.clientId,redirectUri:config.redirectUri,
      responseType:"code",codeChallengeMethod:"S256",codeChallenge:input.codeChallenge,state:input.state},config,p);
    return {...result,state:input.state,issuer:config.issuer,labOnly:true};
  });
  route("/exchange",z.object({code:token,codeVerifier:z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    clientId:z.literal(config.clientId),redirectUri:z.literal(config.redirectUri),proof}).strict(),false,async(_req,input)=>{
    const p=await nativePrincipal(input.code,input.proof.publicKeySpki,"code");
    return exchangeMobileCodeWithDeviceProof(codes,sessions,input,p,input.proof);
  });
  route("/session/challenge",z.object({handle:token,publicKeySpki}).strict(),false,async(_req,input)=>{
    const p=await nativePrincipal(input.handle,input.publicKeySpki,"session");
    return sessionChallenge(p,input.handle,{kind:"issue"});
  });
  route("/session/probe",z.object({handle:token,nonce:token,proof}).strict(),false,async(_req,input)=>{
    const p=await nativePrincipal(input.handle,input.proof.publicKeySpki,"session");
    return sessionChallenge(p,input.handle,{kind:"consume",nonce:input.nonce,proof:input.proof});
  });
  route("/session/rotate",z.object({handle:token,proof}).strict(),false,async(_req,input)=>{
    const p=await nativePrincipal(input.handle,input.proof.publicKeySpki,"session");
    return rotateMobileSessionWithDeviceProof(sessions,input.handle,p,input.proof);
  });
  // Logout is a strictly destructive operation. It must remain possible
  // after team/RBAC withdrawal and when a rotation ACK was lost. Authenticate
  // the immutable stored scope and dedicated device signature, NOT a caller
  // supplied principal. It never renews or authorizes an operational session.
  const revokeFamily=async(sessionHash:string,keyProof:MobileDeviceProof)=>{
    const db=await database(),deviceId=mobileDeviceFingerprint(keyProof.publicKeySpki),deviceHash=hash(deviceId);
    await db.transaction(async tx=>{
      // Device -> session is the shared lock order with rotation and admin
      // revocation. Retired handles identify only their original family.
      const device=(await tx.select().from(mobileRegisteredDevices)
        .where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
      const row=(await tx.select().from(mobileSessions)
        .where(eq(mobileSessions.sessionHash,sessionHash)).limit(1).for("update"))[0];
      if(!device||!row||row.deviceHash!==deviceHash||!same(device,row))deny();
      assertMobileRevocationDigestProof(sessionHash,{...row,deviceId},keyProof);
      const now=Date.now();
      if(!Number.isSafeInteger(now)||now<row.issuedAtMs)deny();
      const family=row.familyHash??row.sessionHash;
      await tx.update(mobileSessions).set({revokedAtMs:now}).where(and(
        eq(mobileSessions.deviceHash,deviceHash),eq(mobileSessions.userId,row.userId),
        eq(mobileSessions.organizationId,row.organizationId),eq(mobileSessions.teamId,row.teamId),
        or(eq(mobileSessions.sessionHash,family),eq(mobileSessions.familyHash,family)),
        isNull(mobileSessions.revokedAtMs)));
    });
    return {revoked:true,labOnly:true};
  };
  route("/session/revoke",z.object({handle:token,proof}).strict(),false,async(_req,input)=>
    revokeFamily(hash(input.handle),input.proof));
  route("/session/revoke-confirm",z.object({sessionHash:z.string().regex(/^[0-9a-f]{64}$/),proof}).strict(),false,async(_req,input)=>
    revokeFamily(input.sessionHash,input.proof));
  router.use((_req:Request,res:Response)=>{res.status(404).json({error:"Not found"});});
  app.use("/api/mobile-homologation",router);return true;
}
