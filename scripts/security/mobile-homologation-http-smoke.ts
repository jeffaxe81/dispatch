import assert from "node:assert/strict";
import {generateKeyPairSync,randomBytes,randomUUID,sign} from "node:crypto";
import express from "express";
import {and,eq} from "drizzle-orm";
import superjson from "superjson";
import {createExpressMiddleware} from "@trpc/server/adapters/express";
import {rootRouter} from "../../server/rootRouter";
import {createContext} from "../../server/_core/context";
import {requireSameOriginTrpcMutation} from "../../server/_core/trpcCsrf";
import {COOKIE_NAME} from "../../shared/const";
import {users,teams,organizations,teamLocations,auditLogs,incidents,incidentAssignments,incidentEvents,organizationalUnits,accessRoles,accessPermissions,rolePermissions,userRoleAssignments} from "../../drizzle/schema";
import {incidentTenantScopes} from "../../drizzle/tenantScopeSchema";
import {getDb,respondToAssignment,transitionIncident,recordTeamLocation,updateIncident,createIncident,permanentlyDeleteIncident} from "../../server/dbLegacy";
import {createLocalSessionToken,revokeLocalSessionFromRequest,verifyLocalSessionToken} from "../../server/localAuth";
import {registerMobileHomologationRoutes} from "../../server/mobileHomologationRoutes";
import {mobileHomologationEnabled} from "../../server/mobileHomologationGate";
import {mobileDeviceFingerprint,mobileChallengeProofMessage,mobileDeviceProofMessage} from "../../server/mobileDeviceProof";
import {pkceS256Challenge} from "../../server/mobileAuthContract";
import {mobileDeviceEnrollments,mobileRequestNonces} from "../../server/mobileHomologationSchema";
import {mobileSessions} from "../../server/mobileSessionSchema";
import {localAuthSessions} from "../../drizzle/localAuthSessionsSchema";
import {hashLocalSessionId} from "../../server/localAuthSessions";
import {mobileAuthorizationCodes} from "../../server/mobileAuthorizationCodeSchema";
import {mobileRegisteredDevices} from "../../server/mobileDeviceRegistrySchema";
import {hashMobileDeviceIdentifier} from "../../server/mobileDeviceRegistry";
import type {Server} from "node:http";
const start=async(app:express.Express)=>new Promise<Server>(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
const base=(s:Server)=>"http://127.0.0.1:"+(s.address() as {port:number}).port;
const stop=(s:Server)=>new Promise<void>((resolve,reject)=>s.close(e=>e?reject(e):resolve()));
async function main(){
  assert(mobileHomologationEnabled());
  for(const env of [{NODE_ENV:"production"},{AXE_MOBILE_HOMOLOGATION_ENABLED:"false"},{TRUST_PROXY:"true"},{DATABASE_URL:"mysql://mobile_auth_ci:x@127.0.0.1/production"}])
    assert(!mobileHomologationEnabled({...process.env,...env}));
  const db=await getDb();assert(db);
  const label="LAB"+randomUUID().replaceAll("-","").slice(0,16),pw="disposable-ci-password-hash";
  const [o]=await db.insert(organizations).values({code:label,name:label});
  const organizationId=o.insertId;
  const [t]=await db.insert(teams).values({code:label,name:label,agency:label,organizationId});
  const teamId=t.insertId;
  const [a]=await db.insert(users).values({openId:label+"agent",operationalRole:"agente",teamId,passwordHash:pw});
  const [b]=await db.insert(users).values({openId:label+"admin",role:"admin",operationalRole:"administrador",passwordHash:pw});
  const userId=a.insertId,adminId=b.insertId;
  const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"}),other=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const publicKeySpki=pair.publicKey.export({type:"spki",format:"der"}).toString("base64url");
  const deviceId=mobileDeviceFingerprint(publicKeySpki),deviceHash=hashMobileDeviceIdentifier(deviceId);
  const principal={userId,organizationId,teamId,deviceId};
  const fixtureDeviceHashes=[deviceHash];
  const agent=await createLocalSessionToken(userId,pw),admin=await createLocalSessionToken(adminId,pw);
  const app=express(),app2=express();assert(registerMobileHomologationRoutes(app));assert(registerMobileHomologationRoutes(app2));
  // Exercise the same tRPC runtime and cookie authorization as the web Mobile.
  for(const instance of [app,app2]){
    instance.use("/api/trpc",requireSameOriginTrpcMutation,createExpressMiddleware({router:rootRouter,createContext}));
    instance.post("/lab/logout",requireSameOriginTrpcMutation,async(req,res)=>{
      await revokeLocalSessionFromRequest(req);res.json({ok:true});
    });
  }
  const s=await start(app),s2=await start(app2);
  const post=async(path:string,body:unknown,cookie?:string,server=s,extra:Record<string,string>={})=>{
    const headers:Record<string,string>={"content-type":"application/json",...extra};
    if(cookie){headers.cookie=COOKIE_NAME+"="+cookie;headers.origin=base(server);headers["x-organization-id"]=String(organizationId);}
    const res=await fetch(base(server)+"/api/mobile-homologation"+path,{method:"POST",headers,body:JSON.stringify(body)});
    return {status:res.status,body:await res.json() as Record<string,unknown>};
  };
  const makeProof=(wire:Buffer,key=pair.privateKey)=>({publicKeySpki,signature:sign("sha256",wire,key).toString("base64url")});
  const codeVerifier="A".repeat(43),challenge=pkceS256Challenge(codeVerifier),state="L".repeat(43);
  const auth={deviceId,codeChallenge:challenge,state};
  let secondAdminId:number|undefined;
  let fixtureIncidentId:number|undefined,fixtureAssignmentId:number|undefined,otherOrganizationId:number|undefined;
  let dynamicRoleId:number|undefined,dynamicAssignmentId:number|undefined,createdPermissionId:number|undefined;
  const fixtureUnitIds:number[]=[];
  let editRoleId:number|undefined,editAssignmentId:number|undefined,createdEditPermissionId:number|undefined,createdCreatePermissionId:number|undefined;
  try{
    assert.equal((await post("/enroll/begin",{publicKeySpki})).status,403);
    assert.equal((await post("/enroll/begin",{publicKeySpki},agent,s,{"x-forwarded-for":"127.0.0.1"})).status,404);
    // Hold a physical row while another HTTP instance starts the write.
    // The unlocked preliminary checks may still see the old committed actor.
    const raceRevokedCookie=async(path:string,body:unknown,actorId:number)=>{
      const cookie=await createLocalSessionToken(actorId,pw),identity=await verifyLocalSessionToken(cookie);assert(identity);
      let delayed:Promise<{status:number;body:Record<string,unknown>}>|undefined;
      await db.transaction(async tx=>{
        await tx.update(localAuthSessions).set({revokedAt:new Date()})
          .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity.jti)));
        let settled=false;
        delayed=post(path,body,cookie,s2).then(result=>{settled=true;return result;});
        await new Promise(resolve=>setTimeout(resolve,150));
        assert.equal(settled,false,"Enrollment administrative write must wait for the durable browser session");
      });
      assert.equal((await delayed)?.status,403);
    };
    await raceRevokedCookie("/enroll/begin",{publicKeySpki},userId);
    assert.equal((await db.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash))).length,0);
    const begin=await post("/enroll/begin",{publicKeySpki},agent);assert.equal(begin.status,200);
    const nonce=String(begin.body.nonce),wire=mobileChallengeProofMessage("enrollment-confirm",nonce,principal,nonce);
    assert.equal((await post("/authorize",auth,agent)).status,403);
    assert.equal((await post("/enroll/approve",{deviceId},admin)).status,403);
    assert.equal((await post("/enroll/confirm",{nonce,proof:makeProof(wire,other.privateKey)},agent)).status,403);
    await raceRevokedCookie("/enroll/confirm",{nonce,proof:makeProof(wire)},userId);
    const [pending]=await db.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,deviceHash));
    assert.equal(pending.provedAtMs,null);
    assert.equal((await post("/enroll/confirm",{nonce,proof:makeProof(wire)},agent)).status,200);
    assert.equal((await post("/enroll/confirm",{nonce,proof:makeProof(wire)},agent)).status,403);
    assert.equal((await post("/enroll/approve",{deviceId},agent)).status,403);
    await raceRevokedCookie("/enroll/approve",{deviceId},adminId);
    assert.equal((await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash))).length,0);
    let delayedApproval:Promise<{status:number;body:Record<string,unknown>}>|undefined;
    await db.transaction(async tx=>{
      await tx.update(users).set({active:false}).where(eq(users.id,userId));
      let settled=false;
      delayedApproval=post("/enroll/approve",{deviceId},admin,s2).then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Approval must wait behind target actor withdrawal");
    });
    try{assert.equal((await delayedApproval)?.status,403);
      assert.equal((await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash))).length,0);
    }finally{await db.update(users).set({active:true}).where(eq(users.id,userId));}
    const approvals=await Promise.all([post("/enroll/approve",{deviceId},admin),post("/enroll/approve",{deviceId},admin,s2)]);
    assert.deepEqual(approvals.map(r=>r.status).sort(),[200,403]);
    console.log("PASS: transactional device enrollment, confirmation, administrator logout and target withdrawal");
    // Browser code issuance must also contend with the originating signed
    // cookie's durable registry row. A pre-authorized request cannot insert a
    // grant after a concurrent logout commits.
    const otherCookie=await createLocalSessionToken(userId,pw);
    const otherIdentity=await verifyLocalSessionToken(otherCookie);assert(otherIdentity);
    const codeCountBefore=(await db.select().from(mobileAuthorizationCodes).where(eq(mobileAuthorizationCodes.deviceHash,deviceHash))).length;
    let delayedGrant:Promise<{status:number;body:Record<string,unknown>}>|undefined;
    await db.transaction(async tx=>{
      await tx.update(localAuthSessions).set({revokedAt:new Date()})
        .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(otherIdentity.jti)));
      let settled=false;
      delayedGrant=post("/authorize",auth,otherCookie,s2).then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"PKCE authorization must wait for originating browser session");
    });
    assert.equal((await delayedGrant)?.status,403);
    assert.equal((await db.select().from(mobileAuthorizationCodes).where(eq(mobileAuthorizationCodes.deviceHash,deviceHash))).length,codeCountBefore);
    console.log("PASS: concurrent browser logout blocks PKCE code issuance at SQL boundary");
    const grant=await post("/authorize",auth,agent);assert.equal(grant.status,200);
    const code=String(grant.body.code),codeWire=mobileDeviceProofMessage("pkce-exchange",code,principal,challenge);
    const exchange={code,codeVerifier,clientId:"axe-despacho-android",redirectUri:"https://app.axe.example/mobile/oauth/callback",proof:makeProof(codeWire)};
    assert.equal((await post("/exchange",{...exchange,proof:makeProof(codeWire,other.privateKey)})).status,403);
    const issued=await post("/exchange",exchange);assert.equal(issued.status,200);
    assert.equal((await post("/exchange",exchange)).status,403);
    const handle=String(issued.body.handle);
    // Two independent HTTP instances compete for the same session. Exactly
    // one challenge may be issued and the winner must remain usable.
    const challenges=await Promise.all(Array.from({length:8},(_,i)=>
      post("/session/challenge",{handle,publicKeySpki},undefined,i%2?s:s2)));
    const issuedChallenges=challenges.filter(r=>r.status===200);
    assert.equal(issuedChallenges.length,1);
    assert.equal(challenges.filter(r=>r.status===403).length,7);
    const c=issuedChallenges[0];
    const n=String(c.body.nonce),probeWire=mobileChallengeProofMessage("session-probe",handle,principal,n);
    assert.equal((await post("/session/challenge",{handle,publicKeySpki},undefined,s2)).status,403);
    const probe={handle,nonce:n,proof:makeProof(probeWire)};
    assert.equal((await post("/session/probe",{...probe,proof:makeProof(probeWire,other.privateKey)})).status,403);
    const race=await Promise.all(Array.from({length:8},(_,i)=>post("/session/probe",probe,undefined,i%2?s:s2)));
    assert.equal(race.filter(r=>r.status===200).length,1);
    assert.equal(race.filter(r=>r.status===403).length,7);
    assert.equal((await post("/session/probe",probe)).status,403);
    // A lost response cannot be replaced while its nonce is outstanding.
    // Expiry permits recovery, but the expired proof must remain unusable.
    const lost=await post("/session/challenge",{handle,publicKeySpki});assert.equal(lost.status,200);
    const lostNonce=String(lost.body.nonce),lostProof={handle,nonce:lostNonce,
      proof:makeProof(mobileChallengeProofMessage("session-probe",handle,principal,lostNonce))};
    const nonceClock=Date.now();
    await db.update(mobileRequestNonces).set({issuedAtMs:nonceClock-65_000,expiresAtMs:nonceClock-5_000})
      .where(eq(mobileRequestNonces.sessionHash,hashMobileDeviceIdentifier(handle)));
    assert.equal((await post("/session/probe",lostProof,undefined,s2)).status,403);
    const fresh=await post("/session/challenge",{handle,publicKeySpki});assert.equal(fresh.status,200);
    assert.equal((await post("/session/probe",lostProof,undefined,s2)).status,403);
    console.log("PASS: 8-way nonce issuance, preserved winner proof, expired challenge recovery and replay denial");
    const freshNonce=String(fresh.body.nonce);
    assert.equal((await post("/session/probe",probe)).status,403);
    const freshProof={handle,nonce:freshNonce,proof:makeProof(mobileChallengeProofMessage("session-probe",handle,principal,freshNonce))};
    await db.update(users).set({active:false}).where(eq(users.id,userId));
    assert.equal((await post("/session/probe",freshProof)).status,403);
    await db.update(users).set({active:true}).where(eq(users.id,userId));
    assert.equal((await post("/session/probe",freshProof)).status,200);
    // The unlocked HTTP principal may still see an active user while
    // withdrawal is in progress. The actual challenge must wait for that
    // actor row and reject after the withdrawal commits, without issuing a nonce.
    let pendingChallenge:Promise<{status:number;body:Record<string,unknown>}>|undefined;
    await db.transaction(async tx=>{
      await tx.update(users).set({active:false}).where(eq(users.id,userId));
      let settled=false;
      pendingChallenge=post("/session/challenge",{handle,publicKeySpki},undefined,s2).then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Native challenge must wait for live actor authorization");
    });
    try{
      assert.equal((await pendingChallenge)?.status,403);
      const [unchangedNonce]=await db.select().from(mobileRequestNonces).where(eq(mobileRequestNonces.sessionHash,hashMobileDeviceIdentifier(handle)));
      assert(unchangedNonce?.consumedAtMs!==null&&unchangedNonce?.consumedAtMs!==undefined,
        "Denied native challenge must not replace the previously consumed nonce");
    }finally{await db.update(users).set({active:true}).where(eq(users.id,userId));}
    console.log("PASS: native nonce challenge revalidates actor after concurrent withdrawal");
    const rotateProof=makeProof(mobileDeviceProofMessage("session-rotate",handle,principal,"-"));
    assert.equal((await post("/session/rotate",{handle,proof:rotateProof},agent)).status,403);
    const rotations=await Promise.all(Array.from({length:8},(_,i)=>
      post("/session/rotate",{handle,proof:rotateProof},undefined,i%2?s:s2)));
    const winners=rotations.filter(r=>r.status===200);
    assert.equal(winners.length,1);
    assert.equal(rotations.filter(r=>r.status===403).length,7);
    const successor=String(winners[0].body.handle);
    assert.ok(successor!==handle,"Rotation must replace the session handle");
    assert.equal(winners[0].body.expiresAtMs,issued.body.expiresAtMs);
    assert.equal((await post("/session/challenge",{handle,publicKeySpki})).status,403);
    const successorChallenge=await post("/session/challenge",{handle:successor,publicKeySpki});
    assert.equal(successorChallenge.status,200);
    const successorNonce=String(successorChallenge.body.nonce);
    const successorProof=makeProof(mobileChallengeProofMessage("session-probe",successor,principal,successorNonce));
    assert.equal((await post("/session/probe",{handle:successor,nonce:successorNonce,proof:successorProof})).status,200);
    // A second independent family on the same device must remain usable
    // after revoking the first, including when its retired handle is used.
    const secondGrant=await post("/authorize",auth,agent);assert.equal(secondGrant.status,200);
    const secondCode=String(secondGrant.body.code);
    const secondIssue=await post("/exchange",{...exchange,code:secondCode,
      proof:makeProof(mobileDeviceProofMessage("pkce-exchange",secondCode,principal,challenge))});
    assert.equal(secondIssue.status,200);
    const independent=String(secondIssue.body.handle);
    const revokeWire=mobileDeviceProofMessage("session-revoke",handle,principal,"-");
    const familyRevoke={handle,proof:makeProof(revokeWire)};
    assert.equal((await post("/session/revoke",{handle,proof:rotateProof})).status,403);
    assert.equal((await post("/session/revoke",{handle,proof:makeProof(revokeWire,other.privateKey)})).status,403);
    assert.equal((await post("/session/revoke",{...familyRevoke,handle:independent})).status,403);
    // A genuine rotation races a proof-bound logout using the retired handle.
    // Either order is valid, but the family must have no active successor.
    const [familyRotation,familyLogout]=await Promise.all([
      post("/session/rotate",{handle:successor,proof:makeProof(mobileDeviceProofMessage("session-rotate",successor,principal,"-"))},undefined,s2),
      post("/session/revoke",familyRevoke)]);
    assert.equal(familyLogout.status,200);
    const receipt={sessionHash:hashMobileDeviceIdentifier(handle),proof:familyRevoke.proof};
    assert.equal((await post("/session/revoke-confirm",receipt,undefined,s2)).status,200);
    assert.equal((await post("/session/revoke-confirm",{...receipt,sessionHash:hashMobileDeviceIdentifier(independent)},undefined,s2)).status,403);
    assert.equal((await post("/session/revoke-confirm",{...receipt,proof:rotateProof},undefined,s2)).status,403);
    console.log("PASS: digest-only logout recovery is idempotent and operation/family-bound");
    assert([200,403].includes(familyRotation.status));
    assert.equal((await post("/session/challenge",{handle:successor,publicKeySpki})).status,403);
    if(familyRotation.status===200)
      assert.equal((await post("/session/challenge",{handle:String(familyRotation.body.handle),publicKeySpki})).status,403);
    // Destructive logout remains possible without current operational RBAC.
    await db.update(teams).set({active:false}).where(eq(teams.id,teamId));
    try{assert.equal((await post("/session/revoke",familyRevoke,undefined,s2)).status,200);}
    finally{await db.update(teams).set({active:true}).where(eq(teams.id,teamId));}
    const independentChallenge=await post("/session/challenge",{handle:independent,publicKeySpki});
    assert.equal(independentChallenge.status,200);
    const independentNonce=String(independentChallenge.body.nonce);
    const independentProof={handle:independent,nonce:independentNonce,
      proof:makeProof(mobileChallengeProofMessage("session-probe",independent,principal,independentNonce))};
    assert.equal((await post("/session/probe",independentProof)).status,200);
    console.log("PASS: device-proof family logout races rotation, rejects cross-operation/key/family proofs, and preserves independent sessions");
    await raceRevokedCookie("/enroll/revoke",{deviceId},adminId);
    const [notRevoked]=await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash));
    assert.equal(notRevoked.revokedAtMs,null);
    // The administrator's active role must be locked before revocation too.
    let delayedRevocation:Promise<{status:number;body:Record<string,unknown>}>|undefined;
    await db.transaction(async tx=>{
      await tx.update(users).set({active:false}).where(eq(users.id,adminId));
      let settled=false;
      delayedRevocation=post("/enroll/revoke",{deviceId},admin,s2).then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Revocation must wait for current administrator");
    });
    try{assert.equal((await delayedRevocation)?.status,403);
      const [stillActive]=await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,deviceHash));
      assert.equal(stillActive.revokedAtMs,null);
    }finally{await db.update(users).set({active:true}).where(eq(users.id,adminId));}
    console.log("PASS: concurrent administrator logout and withdrawal cannot revoke another device");
    // Provision additional genuine P-256 devices for the same actor. All
    // plaintext keys and handles are confined to this disposable test process.
    const enrollAdditional=async()=>{
      const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
      const spki=key.publicKey.export({type:"spki",format:"der"}).toString("base64url");
      const id=mobileDeviceFingerprint(spki),deviceHash=hashMobileDeviceIdentifier(id);
      fixtureDeviceHashes.push(deviceHash);
      const scope={...principal,deviceId:id};
      const proofFor=(message:Buffer)=>({publicKeySpki:spki,signature:sign("sha256",message,key.privateKey).toString("base64url")});
      const e=await post("/enroll/begin",{publicKeySpki:spki},agent,s2);assert.equal(e.status,200);
      const enrollmentNonce=String(e.body.nonce);
      assert.equal((await post("/enroll/confirm",{nonce:enrollmentNonce,proof:proofFor(mobileChallengeProofMessage("enrollment-confirm",enrollmentNonce,scope,enrollmentNonce))},agent)).status,200);
      assert.equal((await post("/enroll/approve",{deviceId:id},admin,s2)).status,200);
      const request={...auth,deviceId:id};
      const g=await post("/authorize",request,agent);assert.equal(g.status,200);
      const code=String(g.body.code);
      const exchanged=await post("/exchange",{...exchange,code,proof:proofFor(mobileDeviceProofMessage("pkce-exchange",code,scope,challenge))},undefined,s2);
      assert.equal(exchanged.status,200);
      const pending=await post("/authorize",request,agent);assert.equal(pending.status,200);
      const pendingCode=String(pending.body.code);
      return {id,deviceHash,scope,spki,proofFor,handle:String(exchanged.body.handle),pendingCode};
    };
    const deviceB=await enrollAdditional(),deviceC=await enrollAdditional();
    const loadDevices=[{id:deviceId,deviceHash,scope:principal,spki:publicKeySpki,proofFor:makeProof,handle:independent},deviceB,deviceC];
    let missing:string;
    // Ensure the actual existing device sorts first: validation of the
    // later missing enrollment must deny the entire batch before mutations.
    do{missing=randomBytes(32).toString("base64url");}
    while(hashMobileDeviceIdentifier(missing)<=deviceHash);
    assert.equal((await post("/enroll/revoke-batch",{deviceIds:[deviceId,missing]},admin)).status,403);
    assert.equal((await post("/enroll/revoke-batch",{deviceIds:[deviceId,deviceId]},admin)).status,403);
    await raceRevokedCookie("/enroll/revoke-batch",{deviceIds:[deviceId,deviceB.id]},adminId);
    for(const item of loadDevices){
      const [registered]=await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,item.deviceHash));
      assert.equal(registered.revokedAtMs,null);
    }
    // Twenty-four valid DB-backed requests across two HTTP replicas, eight
    // per device. Unlike malformed admission tests, each takes SQL locks.
    const pressured=await Promise.all(Array.from({length:24},(_,i)=>{
      const item=loadDevices[i%3];
      return post("/session/challenge",{handle:item.handle,publicKeySpki:item.spki},undefined,i%2?s:s2)
        .then(response=>({item,response}));
    }));
    const winnersByDevice=loadDevices.map(item=>pressured.filter(x=>x.item.id===item.id&&x.response.status===200));
    assert(winnersByDevice.every(group=>group.length===1));
    assert.equal(pressured.filter(x=>x.response.status===403).length,21);
    // Distinct administrators remove the artificial common actor lock, so
    // the overlapping batches really contend on the ordered device rows.
    const [secondAdmin]=await db.insert(users).values({openId:label+"admin2",role:"admin",operationalRole:"administrador",passwordHash:pw});
    secondAdminId=secondAdmin.insertId;
    const admin2=await createLocalSessionToken(secondAdminId,pw);
    const revocationRace=await Promise.all([
      post("/enroll/revoke-batch",{deviceIds:[deviceId,deviceB.id]},admin,s),
      post("/enroll/revoke-batch",{deviceIds:[deviceC.id,deviceB.id]},admin2,s2),
      ...loadDevices.map((item,i)=>post("/session/rotate",{handle:item.handle,
        proof:item.proofFor(mobileDeviceProofMessage("session-rotate",item.handle,item.scope,"-"))},undefined,i%2?s:s2)),
      ...winnersByDevice.map(([winner],i)=>{
        const {item,response}=winner,nonce=String(response.body.nonce);
        return post("/session/probe",{handle:item.handle,nonce,
          proof:item.proofFor(mobileChallengeProofMessage("session-probe",item.handle,item.scope,nonce))},undefined,i%2?s2:s);
      })
    ]);
    assert.deepEqual(revocationRace.slice(0,2).map(x=>x.status),[200,200]);
    assert(revocationRace.slice(2).every(x=>[200,403].includes(x.status)));
    for(const item of loadDevices){
      const [registered]=await db.select().from(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,item.deviceHash));
      assert.notEqual(registered.revokedAtMs,null);
      const sessions=await db.select().from(mobileSessions).where(eq(mobileSessions.deviceHash,item.deviceHash));
      assert(sessions.length>0&&sessions.every(x=>x.revokedAtMs!==null));
      assert.equal((await post("/session/challenge",{handle:item.handle,publicKeySpki:item.spki},undefined,s2)).status,403);
    }
    for(const item of [deviceB,deviceC]){
      const [pending]=await db.select().from(mobileAuthorizationCodes).where(eq(mobileAuthorizationCodes.codeHash,hashMobileDeviceIdentifier(item.pendingCode)));
      assert.notEqual(pending.revokedAtMs,null);
      assert.equal((await post("/exchange",{...exchange,code:item.pendingCode,
        proof:item.proofFor(mobileDeviceProofMessage("pkce-exchange",item.pendingCode,item.scope,challenge))})).status,403);
    }
    console.log("PASS: 24 DB-backed requests across two replicas, 3 devices, 3 winners, 21 denials; overlapping atomic two-administrator batch revocation and no surviving session/code");
    
    // Reproduce a previously authorized command delayed until after its
    // actor/team/incident scope changed, on the actual MySQL write boundary.
    const [otherOrg]=await db.insert(organizations).values({code:label+"B",name:label+"B"});
    otherOrganizationId=otherOrg.insertId;
    const [incident]=await db.insert(incidents).values({
      code:label+"INC",category:"Synthetic RBAC",description:"Isolated lab",address:"Synthetic",
      latitude:"-27.6",longitude:"-48.6",createdByUserId:adminId,assignedTeamId:teamId,
      status:"despachada",statusRevision:7,
    });
    const incidentId=fixtureIncidentId=incident.insertId;
    await db.insert(incidentTenantScopes).values({incidentId,organizationId});
    const [assignment]=await db.insert(incidentAssignments).values({incidentId,teamId,dispatchedByUserId:adminId});
    fixtureAssignmentId=assignment.insertId;
    const session=await verifyLocalSessionToken(agent);assert(session);
    const expectedActor={role:"user" as const,operationalRole:"agente" as const,teamId};
    const responseInput={incidentId,teamId,actorUserId:userId,accepted:true,expectedStatusRevision:7,
      expectedTenantId:organizationId,expectedActor,session};
    await db.update(incidentTenantScopes).set({organizationId:otherOrganizationId}).where(eq(incidentTenantScopes.incidentId,incidentId));
    try{await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});}
    finally{await db.update(incidentTenantScopes).set({organizationId}).where(eq(incidentTenantScopes.incidentId,incidentId));}
    await db.update(users).set({teamId:null}).where(eq(users.id,userId));
    try{await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});}
    finally{await db.update(users).set({teamId}).where(eq(users.id,userId));}
    await db.update(teams).set({organizationId:otherOrganizationId}).where(eq(teams.id,teamId));
    try{await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});}
    finally{await db.update(teams).set({organizationId}).where(eq(teams.id,teamId));}
    const [unmodified]=await db.select().from(incidents).where(eq(incidents.id,incidentId));
    assert.equal(unmodified.status,"despachada");assert.equal(unmodified.statusRevision,7);
    const [pendingAssignment]=await db.select().from(incidentAssignments).where(eq(incidentAssignments.id,assignment.insertId));
    assert.equal(pendingAssignment.status,"pendente");
    assert.equal((await db.select().from(incidentEvents).where(eq(incidentEvents.incidentId,incidentId))).length,0);
    assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,incidentId)))).length,0);

    // Two authenticated attempts against the same revision: exactly one commit.
    const acceptRace=await Promise.allSettled([respondToAssignment(responseInput),respondToAssignment(responseInput)]);
    const acceptWinner=acceptRace.find(result=>result.status==="fulfilled");
    const acceptLoser=acceptRace.find(result=>result.status==="rejected");
    assert(acceptWinner?.status==="fulfilled"&&acceptLoser?.status==="rejected");
    assert.equal(acceptWinner.value.id,incidentId);assert.equal(acceptWinner.value.status,"aceita");
    assert.equal(acceptWinner.value.statusRevision,8);assert.equal(acceptLoser.reason?.code,"CONFLICT");
    const transitionInput={incidentId,actorUserId:userId,nextStatus:"em_atendimento" as const,
      expectedStatus:"aceita" as const,expectedStatusRevision:8,expectedAssignedTeamId:teamId,
      expectedTenantId:organizationId,expectedActor,session,note:"Synthetic active incident"};
    await db.update(teams).set({active:false}).where(eq(teams.id,teamId));
    try{await assert.rejects(transitionIncident(transitionInput),{code:"FORBIDDEN"});}
    finally{await db.update(teams).set({active:true}).where(eq(teams.id,teamId));}
    await db.update(users).set({teamId:null}).where(eq(users.id,userId));
    try{await assert.rejects(transitionIncident(transitionInput),{code:"FORBIDDEN"});}
    finally{await db.update(users).set({teamId}).where(eq(users.id,userId));}
    await assert.rejects(transitionIncident({...transitionInput,expectedAssignedTeamId:null}),{code:"CONFLICT"});
    // Cross the actual tRPC boundary for the successful next revision.
    const transitionHttp=await fetch(base(s2)+"/api/trpc/incidents.transition",{
      method:"POST",headers:{"content-type":"application/json",origin:base(s2),
        cookie:COOKIE_NAME+"="+agent,"x-organization-id":String(organizationId)},
      body:JSON.stringify(superjson.serialize({incidentId,nextStatus:"em_atendimento",expectedStatus:"aceita",
        expectedStatusRevision:8,note:"Synthetic active incident"}))
    });
    assert.equal(transitionHttp.status,200);
    const transitionEnvelope=await transitionHttp.json() as {result:{data:ReturnType<typeof superjson.serialize>}};
    const httpResult=superjson.deserialize<{id:number;status:string;statusRevision:number}>(transitionEnvelope.result.data);
    assert.equal(httpResult.id,incidentId);assert.equal(httpResult.status,"em_atendimento");assert.equal(httpResult.statusRevision,9);
    assert.equal((await db.select().from(incidentEvents).where(eq(incidentEvents.incidentId,incidentId))).length,2);
    assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,incidentId)))).length,2);
    console.log("PASS: locked incident tenant, actor/team withdrawal, concurrent acceptance CAS and exact HTTP mutation revision");
    
    const capture={teamId,latitude:-27.6,longitude:-48.6,accuracyMeters:10,capturedAt:new Date(),captureId:randomUUID()};
    const gps=async(input:typeof capture,server=s,org=organizationId,cookie:string|null=agent)=>{
      const headers:Record<string,string>={"content-type":"application/json",origin:base(server),"x-organization-id":String(org)};
      if(cookie)headers.cookie=COOKIE_NAME+"="+cookie;
      const res=await fetch(base(server)+"/api/trpc/teams.recordLocation",{
        method:"POST",headers,body:JSON.stringify(superjson.serialize(input))
      });
      const raw=await res.text();
      if(res.status===200){
        const envelope=JSON.parse(raw);
        assert.deepEqual(superjson.deserialize(envelope.result.data),{success:true,captureId:input.captureId},
          "GPS HTTP 200 must explicitly acknowledge a committed or idempotent capture");
      }
      return res.status;
    };
    // Two independent HTTP servers may receive an identical capture after an
    // ambiguous connection outcome. Only one history and audit row may exist.
    const replay=await Promise.all([gps(capture,s),gps(capture,s2)]);
    assert.deepEqual(replay,[200,200]);

    // A transferred team is still the same actor/team identity. A valid
    // request to the new organization must not reinsert an old capture UUID.
    // Establish a fresh authorized capture in the destination first, so a
    // denial cannot accidentally pass merely because access was forbidden.
    const transferredCapture={...capture,captureId:randomUUID(),capturedAt:new Date(),latitude:-27.7};
    await db.update(teams).set({organizationId:otherOrganizationId}).where(eq(teams.id,teamId));
    try{
      // Team transfer alone is not permission to capture in the new tenant.
      // Move only the disposable incident scope after proving the denial.
      assert.equal(await gps(transferredCapture,s,otherOrganizationId),403);
      await db.update(incidentTenantScopes).set({organizationId:otherOrganizationId}).where(eq(incidentTenantScopes.incidentId,incidentId));
      assert.equal(await gps(transferredCapture,s,otherOrganizationId),200);
      assert.equal(await gps(transferredCapture,s2,otherOrganizationId),200);
      assert.equal(await gps(capture,s2,otherOrganizationId),409);
      assert.equal(await gps(capture,s,organizationId),403);
      const afterTransfer=await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId));
      assert.equal(afterTransfer.length,2);
      assert.equal(afterTransfer.find(row=>row.captureId===capture.captureId)?.captureScopeOrgId,organizationId);
      assert.equal(afterTransfer.find(row=>row.captureId===transferredCapture.captureId)?.captureScopeOrgId,otherOrganizationId);
    }finally{
      await db.transaction(async tx=>{
        await tx.update(incidentTenantScopes).set({organizationId}).where(eq(incidentTenantScopes.incidentId,incidentId));
        await tx.update(teams).set({organizationId}).where(eq(teams.id,teamId));
      });
    }
    assert.equal(await gps(capture,s2),200);
    assert.equal(await gps(transferredCapture,s2),409);
    console.log("PASS: GPS UUID cannot cross a tenant transfer; fresh destination capture and original-scope retry remain valid");

    // Real managed unit-scoped RBAC, introduced without a session rotation
    // in this disposable fixture to reproduce a previously authorized write.
    const [unitA]=await db.insert(organizationalUnits).values({organizationId,type:"unidade",code:label+"A",name:label+"A"});
    fixtureUnitIds.push(unitA.insertId);
    const [unitB]=await db.insert(organizationalUnits).values({organizationId,type:"unidade",code:label+"B",name:label+"B"});
    fixtureUnitIds.push(unitB.insertId);
    const [role]=await db.insert(accessRoles).values({code:label+"scope",name:label+"scope",defaultScope:"unidade"});
    dynamicRoleId=role.insertId;
    const [existingPermission]=await db.select().from(accessPermissions).where(eq(accessPermissions.code,"occurrences.transition"));
    let permissionId=existingPermission?.id;
    if(!permissionId){
      const [created]=await db.insert(accessPermissions).values({code:"occurrences.transition",resource:"occurrences",action:"transition"});
      permissionId=createdPermissionId=created.insertId;
    }else{assert(existingPermission.active);}
    await db.insert(rolePermissions).values({roleId:role.insertId,permissionId});
    const [managed]=await db.insert(userRoleAssignments).values({userId,activeUserId:userId,roleId:role.insertId,
      organizationId,organizationalUnitId:unitA.insertId,assignedByUserId:adminId});
    dynamicAssignmentId=managed.insertId;
    await db.update(teams).set({organizationalUnitId:unitA.insertId}).where(eq(teams.id,teamId));
    const liveGps={...capture,userId,session,expectedTenantId:organizationId,expectedActor};
    const pause={...transitionInput,nextStatus:"pausada" as const,expectedStatus:"em_atendimento" as const,expectedStatusRevision:9};
    await recordTeamLocation(liveGps); // authorized idempotent duplicate
    await db.update(teams).set({organizationalUnitId:unitB.insertId}).where(eq(teams.id,teamId));
    try{
      await assert.rejects(recordTeamLocation(liveGps),{code:"FORBIDDEN"});
      await assert.rejects(recordTeamLocation({...liveGps,captureId:randomUUID()}),{code:"FORBIDDEN"});
      await assert.rejects(transitionIncident(pause),{code:"FORBIDDEN"});
      await assert.rejects(transitionIncident({...pause,expectedStatusRevision:8}),{code:"FORBIDDEN"});
      await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});
    }finally{await db.update(teams).set({organizationalUnitId:unitA.insertId}).where(eq(teams.id,teamId));}
    await db.update(userRoleAssignments).set({expiresAt:new Date(Date.now()-60000)}).where(eq(userRoleAssignments.id,managed.insertId));
    try{
      await assert.rejects(recordTeamLocation(liveGps),{code:"FORBIDDEN"});
      await assert.rejects(transitionIncident(pause),{code:"FORBIDDEN"});
    }finally{await db.update(userRoleAssignments).set({expiresAt:null}).where(eq(userRoleAssignments.id,managed.insertId));}
    // Hold the same actor row that the operational transaction must lock.
    // The queued GPS replay must observe the committed withdrawal, not the
    // old router decision or the existing capture ID.
    let withheld:Promise<string>|undefined;
    await db.transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).limit(1).for("update");
      await tx.update(userRoleAssignments).set({active:false,activeUserId:null}).where(eq(userRoleAssignments.id,managed.insertId));
      let settled=false;
      withheld=recordTeamLocation(liveGps).then(()=>{settled=true;return "accepted";},
        (error:unknown)=>{settled=true;return (error as {code?:string}).code??"unknown";});
      await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal(settled,false,"GPS must wait behind the actor lock");
    });
    assert.equal(await withheld,"FORBIDDEN");
    await db.update(userRoleAssignments).set({active:true,activeUserId:userId}).where(eq(userRoleAssignments.id,managed.insertId));
    // Organization status is a live write boundary, not just a tenant-picker
    // filter. Hold the organization row across a concurrent write and ensure
    // the known capture cannot succeed after the administrative commit.
    let orgWithdrawal:Promise<string>|undefined;
    await db.transaction(async tx=>{
      await tx.update(organizations).set({active:false}).where(eq(organizations.id,organizationId));
      let settled=false;
      orgWithdrawal=recordTeamLocation(liveGps).then(()=>{settled=true;return "accepted";},
        (error:unknown)=>{settled=true;return (error as {code?:string}).code??"unknown";});
      await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal(settled,false,"GPS waits for the live organization status");
    });
    try{
      assert.equal(await orgWithdrawal,"FORBIDDEN");
      await assert.rejects(recordTeamLocation({...liveGps,captureId:randomUUID()}),{code:"FORBIDDEN"});
      await assert.rejects(transitionIncident(pause),{code:"FORBIDDEN"});
      await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});
      assert.equal(await gps(capture,s2),403);
    }finally{await db.update(organizations).set({active:true}).where(eq(organizations.id,organizationId));}
    await db.update(organizationalUnits).set({active:false}).where(eq(organizationalUnits.id,unitA.insertId));
    try{
      await assert.rejects(recordTeamLocation(liveGps),{code:"FORBIDDEN"});
      await assert.rejects(transitionIncident(pause),{code:"FORBIDDEN"});
      await assert.rejects(respondToAssignment(responseInput),{code:"FORBIDDEN"});
    }finally{await db.update(organizationalUnits).set({active:true}).where(eq(organizationalUnits.id,unitA.insertId));}
    assert.equal(await gps(capture,s2),200);
    console.log("PASS: locked organization withdrawal and inactive unit deny new and replayed operational mutations");
    // A unit-scoped current permission must still work over actual HTTP.
    assert.equal(await gps(capture,s2),200);
    assert.equal((await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId))).length,2);
    const [unchanged]=await db.select().from(incidents).where(eq(incidents.id,incidentId));
    assert.equal(unchanged.status,"em_atendimento");assert.equal(unchanged.statusRevision,9);
    console.log("PASS: live dynamic unit scope, expiration, concurrent managed-role withdrawal and denied GPS replay");

    assert.equal(await gps({...capture,latitude:-27.5}),409);
    assert.equal(await gps({...capture,captureId:randomUUID()},s,organizationId+1000000),403);
    assert.equal(await gps({...capture,captureId:randomUUID()},s,organizationId,null),401);
    // Authorization must precede idempotency lookup, including for known capture IDs.
    assert.equal(await gps(capture,s2,organizationId+1000000),403);
    assert.equal(await gps(capture,s2,organizationId,null),401);
    // A previously accepted capture is not an authorization credential.
    // Withdrawal of the active user must prevent both duplicate and fresh writes.
    await db.update(users).set({active:false}).where(eq(users.id,userId));
    try{
      const denied=await Promise.all([gps(capture,s),gps({...capture,captureId:randomUUID()},s2)]);
      assert(denied.every(status=>status===401||status===403),"Inactive user must not receive a GPS acknowledgement");
    }finally{
      await db.update(users).set({active:true}).where(eq(users.id,userId));
    }
    // The team itself can be withdrawn while the actor and its cookie remain active.
    // Neither a known capture nor a fresh GPS write may succeed for an inactive team.
    await db.update(teams).set({active:false}).where(eq(teams.id,teamId));
    try{
      const deniedTeam=await Promise.all([gps(capture,s),gps({...capture,captureId:randomUUID()},s2)]);
      assert(deniedTeam.every(status=>status===401||status===403),"Inactive team must not receive a GPS acknowledgement");
    }finally{
      await db.update(teams).set({active:true}).where(eq(teams.id,teamId));
    }
    // Restoring the team permits the original authorized idempotent replay,
    // without an additional history or audit record.
    assert.equal(await gps(capture,s2),200);
    const points=await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId));
    const audits=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,teamId),eq(auditLogs.action,"location_received")));
    assert.equal(points.length,2);assert.equal(audits.length,2);
    // A GPS request entering under an existing cookie must wait for the
    // durable revocation to commit, even if its capture UUID is known.
    const raceCookie=await createLocalSessionToken(userId,pw);
    const raceIdentity=await verifyLocalSessionToken(raceCookie);assert(raceIdentity);
    let queuedGps:Promise<string[]>|undefined;
    await db.transaction(async tx=>{
      await tx.update(localAuthSessions).set({revokedAt:new Date()})
        .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(raceIdentity.jti)));
      let settled=false;
      const raceInput={...liveGps,session:raceIdentity};
      const verdict=(input:typeof raceInput)=>recordTeamLocation(input).then(()=>"accepted",
        (error:unknown)=>(error as {code?:string}).code??"unknown");
      queuedGps=Promise.all([verdict(raceInput),verdict({...raceInput,captureId:randomUUID()})])
        .then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"GPS contenders must wait for the durable session lock");
    });
    const revokedGps=await queuedGps;assert(revokedGps?.every(code=>code==="UNAUTHORIZED"||code==="FORBIDDEN"));
    assert.equal((await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId))).length,2);
    assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,teamId),eq(auditLogs.action,"location_received")))).length,2);
    console.log("PASS: in-flight known and fresh GPS writes deny after durable session revocation");
    const logout=await fetch(base(s)+"/lab/logout",{method:"POST",headers:{cookie:COOKIE_NAME+"="+agent,origin:base(s)}});
    assert.equal(logout.status,200);await logout.text();
    assert.equal(await gps({...capture,captureId:randomUUID()},s2),401);
    const deniedReplays=await Promise.all(Array.from({length:8},(_,i)=>gps(capture,i%2?s:s2)));
    assert.deepEqual(deniedReplays,Array(8).fill(401));
    const pointsAfterLogout=await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId));
    const auditsAfterLogout=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,teamId),eq(auditLogs.action,"location_received")));
    assert.equal(pointsAfterLogout.length,2);assert.equal(auditsAfterLogout.length,2);
    console.log("PASS: real HTTP tRPC GPS duplicate, conflict, tenant denial and durable logout with denied known-ID replays");
    assert.equal((await post("/session/challenge",{handle,publicKeySpki})).status,403);
    assert.equal((await post("/authorize",auth,agent)).status,403);
    // Metadata edits previously relied on the unlocked router authorization.
    // A managed admin with an explicit organization grant may edit, but a
    // transaction queued behind withdrawal must not update data/events/audit.
    const [editRole]=await db.insert(accessRoles).values({code:label+"edit",name:label+"edit",defaultScope:"organizacao"});
    editRoleId=editRole.insertId;
    const [existingEdit]=await db.select().from(accessPermissions).where(eq(accessPermissions.code,"occurrences.edit"));
    let editPermissionId=existingEdit?.id;
    if(!editPermissionId){
      const [created]=await db.insert(accessPermissions).values({code:"occurrences.edit",resource:"occurrences",action:"edit"});
      editPermissionId=createdEditPermissionId=created.insertId;
    }else assert(existingEdit.active);
    await db.insert(rolePermissions).values({roleId:editRoleId,permissionId:editPermissionId});
    const [editAssignment]=await db.insert(userRoleAssignments).values({userId:adminId,activeUserId:adminId,
      roleId:editRoleId,organizationId,assignedByUserId:adminId});
    editAssignmentId=editAssignment.insertId;
    const adminIdentity=await verifyLocalSessionToken(admin);assert(adminIdentity);
    const editInput={incidentId,actorUserId:adminId,session:adminIdentity,expectedTenantId:organizationId,
      expectedActor:{role:"admin" as const,operationalRole:"administrador" as const,teamId:null},
      description:"Synthetic authorized edit"};
    const editHttp=await fetch(base(s2)+"/api/trpc/incidents.update",{method:"POST",
      headers:{"content-type":"application/json",origin:base(s2),cookie:COOKIE_NAME+"="+admin,"x-organization-id":String(organizationId)},
      body:JSON.stringify(superjson.serialize({incidentId,description:editInput.description}))});
    assert.equal(editHttp.status,200);await editHttp.text();
    const editEventCount=(await db.select().from(incidentEvents).where(eq(incidentEvents.incidentId,incidentId))).length;
    const editAuditCount=(await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,incidentId)))).length;
    let deniedEdits:Promise<string[]>|undefined;
    await db.transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,adminId)).limit(1).for("update");
      await tx.delete(rolePermissions).where(and(eq(rolePermissions.roleId,editRoleId!),eq(rolePermissions.permissionId,editPermissionId!)));
      let settled=false;
      deniedEdits=Promise.all(Array.from({length:8},(_,i)=>updateIncident({...editInput,description:"Denied synthetic edit "+i})
        .then(()=>"accepted",(error:unknown)=>(error as {code?:string}).code??"unknown")))
        .then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Occurrence edits must wait behind live permission withdrawal");
    });
    assert.deepEqual(await deniedEdits,Array(8).fill("FORBIDDEN"));
    const [afterEdit]=await db.select().from(incidents).where(eq(incidents.id,incidentId));
    assert.equal(afterEdit.description,editInput.description);
    assert.equal((await db.select().from(incidentEvents).where(eq(incidentEvents.incidentId,incidentId))).length,editEventCount);
    assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,incidentId)))).length,editAuditCount);
    console.log("PASS: authorized real HTTP occurrence edit and eight queued metadata writes denied after committed permission withdrawal");
    // Real HTTP load on both router instances: identical authenticated actor
    // and explicit organization grant, mixed with a foreign tenant.
    const [existingCreate]=await db.select().from(accessPermissions).where(eq(accessPermissions.code,"occurrences.create"));
    let createPermissionId=existingCreate?.id;
    if(!createPermissionId){
      const [created]=await db.insert(accessPermissions).values({code:"occurrences.create",resource:"occurrences",action:"create"});
      createPermissionId=createdCreatePermissionId=created.insertId;
    }else assert(existingCreate.active);
    await db.insert(rolePermissions).values({roleId:editRoleId,permissionId:createPermissionId});
    const createBody={category:label+"load",priority:"media" as const,origin:"central" as const,
      description:"Synthetic isolated load",address:"Synthetic address",latitude:-27,longitude:-48};
    const incidentHttp=async(path:string,body:unknown,tenant:number,instance:Server)=>{
      const reply=await fetch(base(instance)+"/api/trpc/incidents."+path,{method:"POST",headers:{
        "content-type":"application/json",origin:base(instance),cookie:COOKIE_NAME+"="+admin,
        "x-organization-id":String(tenant)},body:JSON.stringify(superjson.serialize(body))});
      await reply.text();return reply.status;
    };
    const createStatuses=await Promise.all(Array.from({length:32},(_,i)=>
      incidentHttp("create",createBody,i%2?organizationId:otherOrg.insertId,i%4<2?s:s2)));
    assert.equal(createStatuses.filter(status=>status===200).length,16);
    assert.equal(createStatuses.filter(status=>status===403).length,16);
    const loaded=await db.select().from(incidents).where(eq(incidents.category,createBody.category));
    assert.equal(loaded.length,16);
    for(const row of loaded){
      const [scope]=await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId,row.id));
      assert.equal(scope?.organizationId,organizationId);
      assert.equal((await db.select().from(incidentEvents).where(eq(incidentEvents.incidentId,row.id))).length,1);
      assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,row.id)))).length,1);
    }
    const createInput={...createBody,actorUserId:adminId,session:adminIdentity,organizationId,
      expectedActor:editInput.expectedActor};
    let deniedCreates:Promise<string[]>|undefined;
    await db.transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,adminId)).limit(1).for("update");
      await tx.delete(rolePermissions).where(and(eq(rolePermissions.roleId,editRoleId!),eq(rolePermissions.permissionId,createPermissionId!)));
      let settled=false;
      deniedCreates=Promise.all(Array.from({length:12},()=>createIncident(createInput)
        .then(()=>"accepted",(error:unknown)=>(error as {code?:string}).code??"unknown")))
        .then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Create contenders must wait for the committed grant");
    });
    assert.deepEqual(await deniedCreates,Array(12).fill("FORBIDDEN"));
    assert.equal((await db.select().from(incidents).where(eq(incidents.category,createBody.category))).length,16);
    const toDelete=loaded[0],deleteInput={incidentId:toDelete.id,actorUserId:adminId,session:adminIdentity,
      expectedTenantId:organizationId,expectedActor:editInput.expectedActor,reason:"Synthetic load cleanup"};
    let deniedDeletes:Promise<string[]>|undefined;
    await db.transaction(async tx=>{
      await tx.update(users).set({role:"user"}).where(eq(users.id,adminId));
      let settled=false;
      deniedDeletes=Promise.all(Array.from({length:8},()=>permanentlyDeleteIncident(deleteInput)
        .then(()=>"accepted",(error:unknown)=>(error as {code?:string}).code??"unknown")))
        .then(result=>{settled=true;return result;});
      await new Promise(resolve=>setTimeout(resolve,150));
      assert.equal(settled,false,"Delete contenders must wait for administrative withdrawal");
    });
    try{
      assert.deepEqual(await deniedDeletes,Array(8).fill("FORBIDDEN"));
      assert.equal((await db.select().from(incidents).where(eq(incidents.id,toDelete.id))).length,1);
      assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,toDelete.id)))).length,1);
    }finally{await db.update(users).set({role:"admin"}).where(eq(users.id,adminId));}
    assert.equal(await incidentHttp("permanentlyDelete",{incidentId:toDelete.id,reason:deleteInput.reason},organizationId,s2),200);
    assert.equal((await db.select().from(incidents).where(eq(incidents.id,toDelete.id))).length,0);
    assert.equal((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,toDelete.id)))).length,2);
    await db.delete(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,toDelete.id)));
    console.log("PASS: 32 mixed-tenant real HTTP creates on two instances, 12 denied queued creates and eight denied queued deletions; authorized delete audited");
    // Dedicated router: exact admission boundary without consuming the auth fixture budget.
    const saturationApp=express();
    assert(registerMobileHomologationRoutes(saturationApp));
    const saturationServer=await start(saturationApp);
    try{
      const url=base(saturationServer)+"/api/mobile-homologation/session/probe";
      const request=()=>fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
      for(let batch=0;batch<24;batch++){
        const responses=await Promise.all(Array.from({length:10},request));
        for(const response of responses){assert.equal(response.status,403);await response.text();}
      }
      const blocked=await request();
      assert.equal(blocked.status,429);
      const retry=Number(blocked.headers.get("retry-after"));
      assert(Number.isInteger(retry)&&retry>=1&&retry<=60);
      await blocked.text();
      const malformed=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:"{"});
      assert.equal(malformed.status,429);
      await malformed.text();
      console.log("PASS F01 lab admission boundary and pre-parser rejection");
    }finally{await stop(saturationServer);}
    console.log("PASS mobile homologation HTTP: administrative approval, PKCE, RBAC, 8-way replay, revocation and isolation");
  }finally{
    await Promise.all([stop(s),stop(s2)]);
    for(const fixtureHash of fixtureDeviceHashes){
      const rows=await db.select().from(mobileSessions).where(eq(mobileSessions.deviceHash,fixtureHash));
      for(const row of rows)await db.delete(mobileRequestNonces).where(eq(mobileRequestNonces.sessionHash,row.sessionHash));
      await db.delete(mobileSessions).where(eq(mobileSessions.deviceHash,fixtureHash));
      await db.delete(mobileAuthorizationCodes).where(eq(mobileAuthorizationCodes.deviceHash,fixtureHash));
      await db.delete(mobileRegisteredDevices).where(eq(mobileRegisteredDevices.deviceHash,fixtureHash));
      await db.delete(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.deviceHash,fixtureHash));
    }
    if(fixtureAssignmentId!==undefined)
      await db.delete(auditLogs).where(and(eq(auditLogs.resourceType,"assignment"),eq(auditLogs.resourceId,fixtureAssignmentId)));
    if(fixtureIncidentId!==undefined){
      await db.delete(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,fixtureIncidentId)));
      await db.delete(incidents).where(eq(incidents.id,fixtureIncidentId));
    }
    await db.delete(teamLocations).where(eq(teamLocations.teamId,teamId));
    await db.delete(auditLogs).where(and(eq(auditLogs.resourceType,"team"),eq(auditLogs.resourceId,teamId),eq(auditLogs.action,"location_received")));
    for(const row of await db.select().from(incidents).where(eq(incidents.category,label+"load"))){
      await db.delete(auditLogs).where(and(eq(auditLogs.resourceType,"incident"),eq(auditLogs.resourceId,row.id)));
      await db.delete(incidents).where(eq(incidents.id,row.id));
    }
    if(editAssignmentId!==undefined)await db.delete(userRoleAssignments).where(eq(userRoleAssignments.id,editAssignmentId));
    if(editRoleId!==undefined)await db.delete(accessRoles).where(eq(accessRoles.id,editRoleId));
    if(createdCreatePermissionId!==undefined)await db.delete(accessPermissions).where(eq(accessPermissions.id,createdCreatePermissionId));
    if(createdEditPermissionId!==undefined)await db.delete(accessPermissions).where(eq(accessPermissions.id,createdEditPermissionId));
    if(dynamicAssignmentId!==undefined)await db.delete(userRoleAssignments).where(eq(userRoleAssignments.id,dynamicAssignmentId));
    if(dynamicRoleId!==undefined)await db.delete(accessRoles).where(eq(accessRoles.id,dynamicRoleId));
    if(createdPermissionId!==undefined)await db.delete(accessPermissions).where(eq(accessPermissions.id,createdPermissionId));
    if(secondAdminId!==undefined)await db.delete(users).where(eq(users.id,secondAdminId));
    await db.delete(users).where(eq(users.id,userId));await db.delete(users).where(eq(users.id,adminId));
    await db.delete(teams).where(eq(teams.id,teamId));
    for(const unitId of fixtureUnitIds)await db.delete(organizationalUnits).where(eq(organizationalUnits.id,unitId));
    await db.delete(organizations).where(eq(organizations.id,organizationId));
    if(otherOrganizationId!==undefined)await db.delete(organizations).where(eq(organizations.id,otherOrganizationId));
  }
}
main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
