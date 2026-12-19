/**
 * AXE Despacho native-auth migration smoke: CI-only MySQL 8.4.
 *
 * No routes/tokens/real logins are activated. This script exercises the
 * actual Drizzle/MySQL adapters and a separate MySQL physical connection.
 * It refuses all non-local, non-isolated, non-test databases.
 */
import { drizzle } from "drizzle-orm/mysql2";
import { teams, teamLocations } from "../../drizzle/schema";
import { teamLocationAdvancePredicate } from "../../server/dbLegacy";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { gpsCapturePayloadHash } from "../../server/teamLocationCapture";
import { mobileDeviceFingerprint, mobileDeviceProofMessage } from "../../server/mobileDeviceProof";
import { exchangeMobileCodeWithDeviceProof, rotateMobileSessionWithDeviceProof } from "../../server/mobileBoundSessionService";
import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { pkceS256Challenge } from "../../server/mobileAuthContract";
import { issueMobileAuthorizationCode, redeemMobileAuthorizationCode } from "../../server/mobileAuthCodes";
import { createMySqlMobileCodeStore } from "../../server/mobileCodeMySqlStore";
import { createMySqlMobileSessionStore } from "../../server/mobileSessionMySqlStore";
import {
  hashMobileDeviceIdentifier,
  type RegisteredMobileDevice,
} from "../../server/mobileDeviceRegistry";
import {
  registerApprovedMobileDevice,
  revokeRegisteredMobileDeviceHash,
} from "../../server/mobileDeviceMySqlRegistry";
import {
  issueSessionAfterCodeRedemption,
  verifyMobileSession, revokeMobileSession,
} from "../../server/mobileSessionService";

function isolatedUrl(): string {
  const raw=process.env.DATABASE_URL??"";
  let parsed:URL;
  try {parsed=new URL(raw);}catch{throw Error("URL de banco de homologação inválida.");}
  if(process.env.CI!=="true" || process.env.NODE_ENV!=="test" ||
     process.env.MOBILE_AUTH_MYSQL_SMOKE!=="1" ||
     parsed.protocol!=="mysql:" ||
     !["127.0.0.1","localhost","[::1]"].includes(parsed.hostname) ||
     parsed.pathname!=="/dispatch_mobile_auth_ci" ||
     parsed.username!=="mobile_auth_ci") {
    throw Error("Recusada execução fora do banco isolado de CI.");
  }
  return raw;
}

const verifier="dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const config={
  enabled:true,
  clientId:"axe-despacho-android",
  issuer:"https://identity.axe.example",
  redirectUri:"https://app.axe.example/mobile/oauth/callback",
};
const request={
  clientId:config.clientId,
  redirectUri:config.redirectUri,
  responseType:"code" as const,
  codeChallengeMethod:"S256" as const,
  codeChallenge:pkceS256Challenge(verifier),
  state:"AbCdEfGhiJklMnoPqrStUvWxYz0123456789_ABCDEF",
};

function credentials(code:string) {
  return {code,codeVerifier:verifier,clientId:config.clientId,redirectUri:config.redirectUri};
}
function actor(deviceId:string,scope:{userId:number;organizationId:number;teamId:number}) {
  return {
    deviceId,...scope,
    userActive:true,role:"agente",
    serverAuthorizesOrganization:true,serverAuthorizesTeam:true,
  };
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

async function assertMigration(conn:Connection) {
  for(const [table,requiredIndexes] of [
    ["mobile_registered_devices",["PRIMARY","mobile_registered_devices_user_scope_idx"]],
    ["mobile_authorization_codes",["PRIMARY","mobile_auth_codes_device_idx","mobile_auth_codes_expiry_idx"]],
    ["mobile_sessions",["PRIMARY","mobile_sessions_device_revoked_idx","mobile_sessions_expiry_idx","mobile_sessions_user_org_idx","mobile_sessions_device_family_idx"]],
  ] as const){
    const [rows]=await conn.query<RowDataPacket[]>(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    );
    assert.equal(rows.length,1,`migration 0025 missing table ${table}`);
    const [indexes]=await conn.query<RowDataPacket[]>(
      "SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    );
    const found=new Set(indexes.map(x=>String(x.INDEX_NAME)));
    for(const index of requiredIndexes)
      assert.ok(found.has(index),`missing index ${table}.${index}`);
  }
  const [columns]=await conn.query<RowDataPacket[]>(
    "SELECT COLUMN_NAME,DATA_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mobile_sessions'",
  );
  assert.equal(columns.find(x=>x.COLUMN_NAME==="expires_at_ms")?.DATA_TYPE,"bigint");
  assert.equal(columns.find(x=>x.COLUMN_NAME==="revoked_at_ms")?.IS_NULLABLE,"YES");
}

/** Physical unique-index regression, not an HTTP authorization test. */
async function assertGpsCaptureUniqueness(observer:Connection,other:Connection):Promise<void> {
  const fixture=randomUUID().replaceAll("-","");
  let teamId:number|undefined,userId:number|undefined;
  try {
    const [team]=await observer.execute<ResultSetHeader>(
      "INSERT INTO teams(code,name,agency) VALUES (?,?,?)",[fixture,"Synthetic GPS team","CI"]);
    teamId=team.insertId;
    const [user]=await observer.execute<ResultSetHeader>(
      "INSERT INTO users(openId,teamId) VALUES (?,?)",["gps_"+fixture,teamId]);
    userId=user.insertId;
    const captureId=randomUUID();
    const capturedAt=new Date("2026-01-10T12:00:00.321Z");
    const payloadHash=gpsCapturePayloadHash({latitude:-27.6,longitude:-48.6,capturedAt});
    const sql="INSERT INTO team_locations(team_id,user_id,latitude,longitude,captured_at,capture_id,capture_scope_org_id,capture_payload_hash) VALUES (?,?,?,?,?,?,?,?)";
    const values=(scope:number)=>[team.insertId,user.insertId,-27.6,-48.6,capturedAt,captureId,scope,payloadHash];
    const both=await Promise.allSettled([observer.execute(sql,values(44)),other.execute(sql,values(44))]);
    assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
    const denied=both.find(x=>x.status==="rejected");
    assert.ok(denied?.status==="rejected"&&denied.reason?.code==="ER_DUP_ENTRY");
    // Same ID in another historical organization scope must not collide.
    await observer.execute(sql,values(45));
    const [rows]=await observer.execute<RowDataPacket[]>(
      "SELECT capture_scope_org_id,capture_payload_hash,MICROSECOND(captured_at) AS micros FROM team_locations WHERE team_id=? AND user_id=? AND capture_id=? ORDER BY capture_scope_org_id",
      [team.insertId,user.insertId,captureId]);
    assert.deepEqual(rows.map(row=>Number(row.capture_scope_org_id)),[44,45]);
    assert.ok(rows.every(row=>row.capture_payload_hash===payloadHash));
    assert.ok(rows.every(row=>Number(row.micros)===321000));
    const db=drizzle(observer);
    // Two fixes 1 ms apart, then an older fix arriving late.
    for(const ms of [321,322,320]){
      const time=new Date(capturedAt.getTime()+ms-321);
      await db.insert(teamLocations).values({
        teamId:team.insertId,userId:user.insertId,latitude:"-27.6000000",longitude:"-48.6000000",capturedAt:time,
      });
      await db.update(teams).set({lastLocationAt:time})
        .where(teamLocationAdvancePredicate(team.insertId,time));
    }
    const [points]=await observer.execute<RowDataPacket[]>(
      "SELECT MICROSECOND(captured_at) AS micros FROM team_locations WHERE team_id=? AND capture_id IS NULL ORDER BY captured_at",[teamId]);
    assert.deepEqual(points.map(row=>Number(row.micros)),[320000,321000,322000]);
    const [latest]=await observer.execute<RowDataPacket[]>(
      "SELECT MICROSECOND(last_location_at) AS micros FROM teams WHERE id=?",[teamId]);
    assert.equal(Number(latest[0].micros),322000);
    console.log("PASS: physical MySQL GPS unique capture index, concurrent duplicate rejection, historical organization scope.");
  } finally {
    if(teamId!==undefined)await observer.execute("DELETE FROM team_locations WHERE team_id=?",[teamId]);
    if(userId!==undefined)await observer.execute("DELETE FROM users WHERE id=?",[userId]);
    if(teamId!==undefined)await observer.execute("DELETE FROM teams WHERE id=?",[teamId]);
  }
}

async function main():Promise<void> {
  const url=isolatedUrl();
  const observer=await mysql.createConnection(url);
  const locker=await mysql.createConnection(url);
  const now=Date.now();
  const firstId="CI_DEVICE_"+randomUUID().replaceAll("-","");
  const secondId="CI_DEVICE_"+randomUUID().replaceAll("-","");
  const firstHash=hashMobileDeviceIdentifier(firstId);
  const secondHash=hashMobileDeviceIdentifier(secondId);
  const thirdId="CI_DEVICE_"+randomUUID().replaceAll("-","");
  const thirdHash=hashMobileDeviceIdentifier(thirdId);
  const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const publicKeySpki=pair.publicKey.export({format:"der",type:"spki"}).toString("base64url");
  const boundDevice=mobileDeviceFingerprint(publicKeySpki);
  const boundHash=hashMobileDeviceIdentifier(boundDevice);
  const hashes=[firstHash,secondHash,thirdHash,boundHash];
  const handleHash=(value:string)=>createHash("sha256").update(value,"ascii").digest("hex");
  const codeStore=createMySqlMobileCodeStore();
  const sessionStore=createMySqlMobileSessionStore();
  let transactionOpen=false;
  let orgId:number|undefined,teamId:number|undefined,userId:number|undefined;
  try {
    const [identity]=await observer.query<RowDataPacket[]>("SELECT DATABASE() AS db");
    assert.equal(identity[0]?.db,"dispatch_mobile_auth_ci");
    await assertMigration(observer);
    await assertGpsCaptureUniqueness(observer,locker);

    // Session adapters now require a real current actor, organization and team.
    const fixture="NATIVE"+randomUUID().replaceAll("-","").slice(0,16);
    const [org]=await observer.execute<ResultSetHeader>("INSERT INTO organizations(code,name) VALUES (?,?)",[fixture,fixture]);
    orgId=org.insertId;
    const [team]=await observer.execute<ResultSetHeader>("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",[fixture,fixture,"CI",orgId]);
    teamId=team.insertId;
    const [user]=await observer.execute<ResultSetHeader>("INSERT INTO users(openId,operational_role,teamId) VALUES (?,?,?)",[fixture,"agente",teamId]);
    userId=user.insertId;
    const scope={userId,organizationId:orgId,teamId};
    console.log("PASS: persisted synthetic agent, team and organization fixture");
    const bound=actor(boundDevice,scope);
    const proof=(operation:"pkce-exchange"|"session-rotate",credential:string,challenge:string)=>
      ({publicKeySpki,signature:sign("sha256",mobileDeviceProofMessage(operation,credential,bound,challenge),pair.privateKey).toString("base64url")});

    for(const deviceHash of hashes) {
      const record:RegisteredMobileDevice={
        deviceHash,...scope,
        registeredAtMs:now-10_000,revokedAtMs:null,
      };
      await registerApprovedMobileDevice(record);
    }
    const first=actor(firstId,scope);
    const second=actor(secondId,scope);
    await assert.rejects(registerApprovedMobileDevice({
      deviceHash:firstHash,...scope,
      registeredAtMs:now-1,revokedAtMs:null
    }),"Unique device hash must prohibit duplicate provisioning");

    const issued=await issueMobileAuthorizationCode(codeStore,request,config,first,now);
    const [rows]=await observer.execute<RowDataPacket[]>(
      "SELECT code_hash,device_hash,consumed_at_ms FROM mobile_authorization_codes WHERE device_hash = ?",
      [firstHash]
    );
    assert.equal(rows.length,1);
    assert.match(String(rows[0].code_hash),/^[0-9a-f]{64}$/);
    assert.equal(String(rows[0].code_hash).includes(issued.code),false);
    assert.equal(String(rows[0].device_hash),firstHash);
    const used=await redeemMobileAuthorizationCode(codeStore,credentials(issued.code),first,now+100);
    assert.equal(used.userId,first.userId);
    await assert.rejects(redeemMobileAuthorizationCode(codeStore,credentials(issued.code),first,now+101));

    // Promise contention uses the real MySQL code adapter and shared pool.
    const concurrent=await issueMobileAuthorizationCode(codeStore,request,config,first,now+200);
    const attempts=await Promise.allSettled(Array.from({length:12},()=>
      redeemMobileAuthorizationCode(codeStore,credentials(concurrent.code),first,now+201)
    ));
    assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(attempts.filter(x=>x.status==="rejected").length,11);

    // A code can create ONE short-lived session, observed via another socket.
    const sessionGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+300);
    const native=await issueSessionAfterCodeRedemption(
      codeStore,sessionStore,credentials(sessionGrant.code),first,now+301
    );
    const verified=await verifyMobileSession(sessionStore,native.handle,first,now+350);
    assert.equal(verified.organizationId,scope.organizationId);
    assert.equal(verified.teamId,scope.teamId);
    const [sessionRecords]=await observer.execute<RowDataPacket[]>(
      "SELECT session_hash,device_hash FROM mobile_sessions WHERE device_hash = ?",[firstHash]
    );
    assert.equal(sessionRecords.length,1);
    assert.match(String(sessionRecords[0].session_hash),/^[0-9a-f]{64}$/);
    assert.notEqual(sessionRecords[0].session_hash,native.handle);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,{...first,teamId:999},now+350));
    // Competing reads must independently evaluate current tenant/team scope;
    // a successful verification may never authorize a neighboring request.
    const scopeRace=await Promise.allSettled([
      verifyMobileSession(sessionStore,native.handle,first,now+351),
      verifyMobileSession(sessionStore,native.handle,{...first,organizationId:999},now+351),
      verifyMobileSession(sessionStore,native.handle,{...first,teamId:999},now+351),
      verifyMobileSession(sessionStore,native.handle,{...first,serverAuthorizesOrganization:false},now+351),
      verifyMobileSession(sessionStore,native.handle,second,now+351),
    ]);
    assert.deepEqual(scopeRace.map(x=>x.status),["fulfilled","rejected","rejected","rejected","rejected"]);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,first,native.expiresAtMs));

    // Per-session logout must not revoke another session of the same device.
    // Concurrent retries must preserve the first committed logout timestamp.
    const logoutGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+360);
    const logoutSession=await issueSessionAfterCodeRedemption(
      codeStore,sessionStore,credentials(logoutGrant.code),first,now+361
    );
    await Promise.all(Array.from({length:12},()=>
      revokeMobileSession(sessionStore,logoutSession.handle,now+370)
    ));
    await revokeMobileSession(sessionStore,logoutSession.handle,now+380);
    const [revokedOnce]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_sessions WHERE device_hash=? AND revoked_at_ms IS NOT NULL",
      [firstHash]
    );
    assert.equal(revokedOnce.length,1);
    assert.equal(Number(revokedOnce[0].revoked_at_ms),now+370);
    await assert.rejects(verifyMobileSession(sessionStore,logoutSession.handle,first,now+381));
    assert.equal((await verifyMobileSession(sessionStore,native.handle,first,now+381)).teamId,scope.teamId);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,{...first,organizationId:999},now+381));
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,second,now+381));

    // A rolled-back physical device lock must not lose a waiting logout.
    const rollbackGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+382);
    const rollbackSession=await issueSessionAfterCodeRedemption(
      codeStore,sessionStore,credentials(rollbackGrant.code),first,now+383);
    await locker.beginTransaction();transactionOpen=true;
    await locker.execute("SELECT device_hash FROM mobile_registered_devices WHERE device_hash=? FOR UPDATE",[firstHash]);
    let logoutSettled=false;
    const waitingLogout=sessionStore.revokeSession(handleHash(rollbackSession.handle),now+384)
      .then(()=>{logoutSettled=true;return true;},()=>{logoutSettled=true;return false;});
    await sleep(180);
    assert.equal(logoutSettled,false,"logout must wait for physical device lock");
    await locker.rollback();transactionOpen=false;
    assert.equal(await waitingLogout,true);
    const [afterRollback]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_sessions WHERE session_hash=?",[handleHash(rollbackSession.handle)]);
    assert.equal(Number(afterRollback[0]?.revoked_at_ms),now+384);
    await assert.rejects(verifyMobileSession(sessionStore,rollbackSession.handle,first,now+385));
    await verifyMobileSession(sessionStore,native.handle,first,now+385);
    console.log("PASS: waiting logout survives physical device-lock rollback without revoking independent session.");
    // Invalid direct revocations must finish even while the device is locked.
    await locker.beginTransaction();transactionOpen=true;
    await locker.execute("SELECT device_hash FROM mobile_registered_devices WHERE device_hash=? FOR UPDATE",[firstHash]);
    try {
      await assert.rejects(sessionStore.revokeSession(handleHash(native.handle),-1),/recusada/);
      await assert.rejects(sessionStore.revokeSession("invalid",now+386),/recusada/);
    } finally {
      await locker.rollback();transactionOpen=false;
    }
    await verifyMobileSession(sessionStore,native.handle,first,now+387);


    // Revocation invalidates both already issued grants and future issuance.
    const pendingSecond=await issueMobileAuthorizationCode(codeStore,request,config,second,now+400);
    const existingSecond=await issueMobileAuthorizationCode(codeStore,request,config,second,now+401);
    const secondSession=await issueSessionAfterCodeRedemption(
      codeStore,sessionStore,credentials(existingSecond.code),second,now+402
    );
    await revokeRegisteredMobileDeviceHash(secondHash,now+500);
    const [blockedDevices]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_registered_devices WHERE device_hash=?",[secondHash]
    );
    assert.equal(Number(blockedDevices[0]?.revoked_at_ms),now+500);
    const [blockedCodes]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_authorization_codes WHERE device_hash=? AND consumed_at_ms IS NULL",[secondHash]
    );
    assert.ok(blockedCodes.length>=1);
    assert.ok(blockedCodes.every(x=>x.revoked_at_ms!==null));
    const [blockedSessions]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_sessions WHERE device_hash=?",[secondHash]
    );
    assert.equal(blockedSessions.length,1);
    assert.equal(Number(blockedSessions[0].revoked_at_ms),now+500);
    await assert.rejects(redeemMobileAuthorizationCode(
      codeStore,credentials(pendingSecond.code),second,now+600
    ));
    await assert.rejects(verifyMobileSession(sessionStore,secondSession.handle,second,now+600));
    await assert.rejects(issueMobileAuthorizationCode(codeStore,request,config,second,now+600));
    await revokeRegisteredMobileDeviceHash(secondHash,now+700); // idempotent, preserves original time
    const [blockedTwice]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_registered_devices WHERE device_hash=?",[secondHash]
    );
    assert.equal(Number(blockedTwice[0].revoked_at_ms),now+500);

    // A code is consumed in one transaction, then a session is created in
    // another. Force revocation exactly between the two boundaries using
    // real persistent adapters; no session may escape the revoked device.
    const third=actor(thirdId,scope);
    const gapGrant=await issueMobileAuthorizationCode(codeStore,request,config,third,now+710);
    let createReached=false;
    const revokeDuringCreate={...sessionStore,async create(row:Parameters<typeof sessionStore.create>[0]){
      createReached=true;
      await revokeRegisteredMobileDeviceHash(thirdHash,now+712);
      await sessionStore.create(row);
    }};
    await assert.rejects(issueSessionAfterCodeRedemption(codeStore,revokeDuringCreate,
      credentials(gapGrant.code),third,now+711));
    assert.equal(createReached,true);
    const [spent]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms,revoked_at_ms FROM mobile_authorization_codes WHERE device_hash=?",[thirdHash]);
    assert.equal(spent.length,1);
    assert.equal(Number(spent[0].consumed_at_ms),now+711);
    assert.equal(Number(spent[0].revoked_at_ms),now+712);
    const [noSession]=await observer.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM mobile_sessions WHERE device_hash=?",[thirdHash]);
    assert.equal(Number(noSession[0].total),0);
    await assert.rejects(issueSessionAfterCodeRedemption(codeStore,sessionStore,credentials(gapGrant.code),third,now+713));
    console.log("PASS: concurrent device revocation between code consumption and session insert blocks session; spent code stays spent.");

    // Proof-bound exchange, atomic rotation and family logout against real MySQL.
    const makeBoundSession=async(time:number)=>{
      const grant=await issueMobileAuthorizationCode(codeStore,request,config,bound,time);
      const p=proof("pkce-exchange",grant.code,request.codeChallenge);
      await assert.rejects(exchangeMobileCodeWithDeviceProof(codeStore,sessionStore,credentials(grant.code),
        bound,{...p,signature:"AAAA"},time+1));
      await assert.rejects(exchangeMobileCodeWithDeviceProof(codeStore,sessionStore,credentials(grant.code),
        {...bound,teamId:99},p,time+1));
      const session=await exchangeMobileCodeWithDeviceProof(codeStore,sessionStore,credentials(grant.code),bound,p,time+1);
      await assert.rejects(exchangeMobileCodeWithDeviceProof(codeStore,sessionStore,credentials(grant.code),bound,p,time+2));
      return session;
    };
    // An initially valid exchange can lose permission after consuming its code,
    // before the separate INSERT transaction starts. Force the SQL user lock
    // to hold withdrawal until the real session adapter is waiting.
    const actorGrant=await issueMobileAuthorizationCode(codeStore,request,config,bound,now+714);
    let actorBoundaryConfirmed=false;
    const actorDenied={...sessionStore,async create(row:Parameters<typeof sessionStore.create>[0]){
      await locker.beginTransaction();transactionOpen=true;
      await locker.execute("UPDATE users SET active=false WHERE id=?",[scope.userId]);
      let settled=false;
      const pending=sessionStore.create(row).then(()=>{settled=true;return "allowed";},()=>{settled=true;return "denied";});
      await sleep(120);
      assert.equal(settled,false,"session INSERT must wait for locked actor");
      await locker.commit();transactionOpen=false;
      try{assert.equal(await pending,"denied");}
      finally{await observer.execute("UPDATE users SET active=true WHERE id=?",[scope.userId]);}
      actorBoundaryConfirmed=true;
      throw new Error("Actor withdrawal confirmed");
    }};
    await assert.rejects(exchangeMobileCodeWithDeviceProof(codeStore,actorDenied,credentials(actorGrant.code),bound,
      proof("pkce-exchange",actorGrant.code,request.codeChallenge),now+715));
    assert.equal(actorBoundaryConfirmed,true);
    const [actorSpent]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_authorization_codes WHERE code_hash=?",[handleHash(actorGrant.code)]);
    assert.equal(Number(actorSpent[0].consumed_at_ms),now+715);
    const [actorSessions]=await observer.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM mobile_sessions WHERE device_hash=?",[boundHash]);
    assert.equal(Number(actorSessions[0].total),0);
    console.log("PASS: actor withdrawal between code consumption and SQL session issuance leaves code spent and no session");

    const rotating=await makeBoundSession(now+720);
    const independent=await makeBoundSession(now+730);
    // Force a duplicate primary key INSERT after retirement; MySQL must undo retirement.
    await assert.rejects(sessionStore.rotate(handleHash(rotating.handle),{
      sessionHash:handleHash(independent.handle),deviceHash:boundHash,userId:bound.userId,
      organizationId:bound.organizationId,teamId:bound.teamId,issuedAtMs:now+740,
      expiresAtMs:rotating.expiresAtMs,revokedAtMs:null
    },now+740));
    await verifyMobileSession(sessionStore,rotating.handle,bound,now+741);
    // Withdrawal after the initial active read must still prevent retirement
    // and successor insertion at the rotation transaction boundary.
    let rotationBoundaryConfirmed=false;
    const denyRotation={...sessionStore,async rotate(old:Parameters<typeof sessionStore.rotate>[0],replacement:Parameters<typeof sessionStore.rotate>[1],time:number){
      await locker.beginTransaction();transactionOpen=true;
      await locker.execute("UPDATE organizations SET active=false WHERE id=?",[scope.organizationId]);
      let settled=false;
      const pending=sessionStore.rotate(old,replacement,time).then(()=>{settled=true;return "allowed";},()=>{settled=true;return "denied";});
      await sleep(120);
      assert.equal(settled,false,"rotation must wait for locked organization");
      await locker.commit();transactionOpen=false;
      try{assert.equal(await pending,"denied");}
      finally{await observer.execute("UPDATE organizations SET active=true WHERE id=?",[scope.organizationId]);}
      rotationBoundaryConfirmed=true;
      throw new Error("Organization withdrawal confirmed");
    }};
    await assert.rejects(rotateMobileSessionWithDeviceProof(denyRotation,rotating.handle,bound,
      proof("session-rotate",rotating.handle,"-"),now+741));
    assert.equal(rotationBoundaryConfirmed,true);
    await verifyMobileSession(sessionStore,rotating.handle,bound,now+741);
    const rp=proof("session-rotate",rotating.handle,"-");
    const attemptsRotate=await Promise.allSettled(Array.from({length:12},()=>
      rotateMobileSessionWithDeviceProof(sessionStore,rotating.handle,bound,rp,now+742)));
    const winners=attemptsRotate.flatMap(r=>r.status==="fulfilled"?[r.value]:[]);
    assert.equal(winners.length,1);
    assert.equal(winners[0].expiresAtMs,rotating.expiresAtMs);
    await assert.rejects(verifyMobileSession(sessionStore,rotating.handle,bound,now+743));
    await verifyMobileSession(sessionStore,winners[0].handle,bound,now+743);
    const nextProof=proof("session-rotate",winners[0].handle,"-");
    // A correct signature alone is insufficient when live RBAC is withdrawn.
    for(const denied of [{userActive:false},{serverAuthorizesTeam:false},{serverAuthorizesOrganization:false}]){
      await assert.rejects(rotateMobileSessionWithDeviceProof(sessionStore,winners[0].handle,
        {...bound,...denied},nextProof,now+744));
    }
    await verifyMobileSession(sessionStore,winners[0].handle,bound,now+744);
    const secondRotation=await rotateMobileSessionWithDeviceProof(sessionStore,winners[0].handle,bound,nextProof,now+745);
    assert.equal(secondRotation.expiresAtMs,rotating.expiresAtMs);
    await assert.rejects(verifyMobileSession(sessionStore,winners[0].handle,bound,now+746));
    await verifyMobileSession(sessionStore,secondRotation.handle,bound,now+746);
    // A tombstone from the first generation must revoke a second-generation successor.
    await revokeMobileSession(sessionStore,rotating.handle,now+747);
    await assert.rejects(verifyMobileSession(sessionStore,secondRotation.handle,bound,now+748));
    await verifyMobileSession(sessionStore,independent.handle,bound,now+748);
    const logoutRace=await makeBoundSession(now+750);
    const [rotation,logout]=await Promise.allSettled([
      rotateMobileSessionWithDeviceProof(sessionStore,logoutRace.handle,bound,
        proof("session-rotate",logoutRace.handle,"-"),now+760),
      revokeMobileSession(sessionStore,logoutRace.handle,now+760)
    ]);
    assert.equal(logout.status,"fulfilled");
    await assert.rejects(verifyMobileSession(sessionStore,logoutRace.handle,bound,now+761));
    if(rotation.status==="fulfilled")
      await assert.rejects(verifyMobileSession(sessionStore,rotation.value.handle,bound,now+761));
    await verifyMobileSession(sessionStore,independent.handle,bound,now+761);
    await revokeRegisteredMobileDeviceHash(boundHash,now+762);
    await assert.rejects(verifyMobileSession(sessionStore,independent.handle,bound,now+763));
    console.log("PASS: P-256 proof-bound PKCE, rotation 12-way race, rollback on duplicate insert, multi-generation family logout, live RBAC withdrawal, concurrent family logout and isolated independent session.");

    // Critical two-physical-connection race: the first connection revokes
    // registration while a second backend transaction is trying to issue.
    // Acquiring a row lock after that commit MUST observe revoked status.
    await locker.beginTransaction();
    transactionOpen=true;
    const [locked]=await locker.execute<RowDataPacket[]>(
      "SELECT device_hash FROM mobile_registered_devices WHERE device_hash=? FOR UPDATE",[firstHash]
    );
    assert.equal(locked.length,1);
    await locker.execute<ResultSetHeader>(
      "UPDATE mobile_registered_devices SET revoked_at_ms=? WHERE device_hash=?",[now+800,firstHash]
    );
    let done=false;
    const waiting=issueMobileAuthorizationCode(
      codeStore,request,config,first,now+801
    ).then(
      ()=>{done=true;return "issued" as const;},
      ()=>{done=true;return "denied" as const;}
    );
    let readDone=false;
    const waitingRead=verifyMobileSession(sessionStore,native.handle,first,now+801).then(
      ()=>{readDone=true;return "allowed" as const;},()=>{readDone=true;return "denied" as const;});
    await sleep(180);
    assert.equal(readDone,false,"verify must wait for device revocation lock");
    assert.equal(done,false,"issue must wait while physical MySQL device row is locked");
    await locker.commit();
    transactionOpen=false;
    assert.equal(await waiting,"denied","issued grants must be refused after revoked lock commits");
    assert.equal(await waitingRead,"denied","session checks must observe revoked device under the same lock");
    await revokeRegisteredMobileDeviceHash(firstHash,now+802);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,first,now+803));
    const [firstSessions]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_sessions WHERE session_hash=?",[sessionRecords[0].session_hash]
    );
    assert.equal(Number(firstSessions[0]?.revoked_at_ms),now+800);

    // A known, revoked device remains blocked even after attempted re-enroll.
    await assert.rejects(registerApprovedMobileDevice({
      deviceHash:firstHash,...scope,
      registeredAtMs:now+900,revokedAtMs:null
    }));
    process.stdout.write("PASS: MySQL 8.4 migration 0025; PKCE single-use; multi-connection lock; session and device revocation.\\n");
  } finally {
    if(transactionOpen)await locker.rollback().catch(()=>{});
    // All mutation is confined to the per-run throwaway CI database.
    for(const hash of hashes){
      await observer.execute("DELETE FROM mobile_sessions WHERE device_hash=?",[hash]).catch(()=>{});
      await observer.execute("DELETE FROM mobile_authorization_codes WHERE device_hash=?",[hash]).catch(()=>{});
      await observer.execute("DELETE FROM mobile_registered_devices WHERE device_hash=?",[hash]).catch(()=>{});
    }
    if(userId!==undefined)await observer.execute("DELETE FROM users WHERE id=?",[userId]).catch(()=>{});
    if(teamId!==undefined)await observer.execute("DELETE FROM teams WHERE id=?",[teamId]).catch(()=>{});
    if(orgId!==undefined)await observer.execute("DELETE FROM organizations WHERE id=?",[orgId]).catch(()=>{});
    await locker.end().catch(()=>{});
    await observer.end().catch(()=>{});
  }
}

// This standalone CLI uses the production-style Drizzle connection pool,
// whose idle MySQL sockets remain open after tests. Only exit after cleanup.
void main().then(
  ()=>{process.stdout.write("Mobile auth MySQL smoke completed.\\n",()=>process.exit(0));},
  error=>{
    // Never include grant codes, session handles or raw device IDs in logs.
    const detail=error as {code?:unknown;cause?:{code?:unknown}}|undefined;
    const code=detail?.code??detail?.cause?.code;
    const safeCode=typeof code==="string"&&/^[A-Z0-9_]{1,64}$/.test(code)?` (${code})`:"";
    process.stderr.write("Mobile auth CI MySQL smoke failed: "+
      (error instanceof Error?error.name:"UnknownError")+safeCode+"\\n",()=>process.exit(1));
  },
);
