/**
 * AXE Despacho native-auth migration smoke: CI-only MySQL 8.4.
 *
 * No routes/tokens/real logins are activated. This script exercises the
 * actual Drizzle/MySQL adapters and a separate MySQL physical connection.
 * It refuses all non-local, non-isolated, non-test databases.
 */
import assert from "node:assert/strict";
import {createServer,request as httpsRequest} from "node:https";
import {execFileSync,spawn} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readNativeExchangeBody,runNativeExchangeStreamLab,NATIVE_EXCHANGE_PATH,NATIVE_EXCHANGE_CONTENT_TYPE} from "../../server/mobileExchangeWire";
import { randomUUID, randomBytes, generateKeyPairSync, sign, createHash } from "node:crypto";
import {MOBILE_JAVA_SOURCES,MOBILE_JAVA_SOURCE_COMMIT} from "./mobile-native-java-fixture";
import {MOBILE_SEQUENCED_GPS_JAVA,MOBILE_SEQUENCED_GPS_JAVA_COMMIT} from "./mobile-sequenced-gps-java-fixture";
import { enrollApprovedMobileKey, loadApprovedMobileKey } from "../../server/mobileDeviceKeyRegistry";
import {executeNativeLabIncidentCommand} from "../../server/mobileNativeIncidentLab";
import {recordNativeLabPosition,recordSequencedNativeLabPosition} from "../../server/mobileNativeGpsLab";
import {recordTeamLocation} from "../../server/dbLegacy";
import {readAuthenticatedLabFieldIdentity} from "../../server/mobileFieldIdentity";
import { readCandidateFieldSnapshot,readAuthenticatedLabFieldSnapshot } from "../../server/mobileFieldSnapshot";
import { listIncidentsForTenantSnapshotCandidate } from "../../server/tenantOperational";
import { issueAtomicProofBoundLabSession } from "../../server/mobileAtomicProofExchange";
import { createMySqlDeviceProofStore } from "../../server/mobileDeviceProofMySqlStore";
import { deviceProofCodeHash, deviceProofMessage, issueDeviceProofChallenge, verifyAndConsumeDeviceProof } from "../../server/mobileDeviceProof";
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
  issueSessionAfterCodeRedemption,MOBILE_SESSION_TTL_MS,
  verifyMobileSession,revokeMobileSession,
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
function actor(deviceId:string) {
  return {
    deviceId,userId:31,organizationId:44,teamId:55,
    userActive:true,role:"agente",
    serverAuthorizesOrganization:true,serverAuthorizesTeam:true,
  };
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

/** Compile the exact Mobile Java sources in a disposable directory. */
function compileMobileJava(dir:string){
  const paths=MOBILE_JAVA_SOURCES.map(file=>{
    const bytes=Buffer.from(file.source,"utf8");
    const digest=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
    assert.equal(digest,file.sha,"Mobile Java source snapshot mismatch");
    const path=join(dir,file.name);
    writeFileSync(path,bytes);
    return path;
  });
  execFileSync("javac",["-encoding","UTF-8","-d",dir,...paths],{stdio:"ignore",timeout:30_000});
}
function runMobileJava(dir:string,port:number,certPath:string,input:unknown):Promise<{handle:string;expiresAtMs:number}>{
  const fields=input as Record<string,string>;
  const stdin=["code","codeVerifier","clientId","redirectUri","nonce","signature"].map(key=>{
    const value=fields[key];
    assert.ok(typeof value==="string"&&!/[\r\n]/.test(value));
    return value;
  }).join("\n");
  return new Promise((resolve,reject)=>{
    const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeCentralLabClient",
      "https://127.0.0.1:"+port+NATIVE_EXCHANGE_PATH,certPath],{stdio:["pipe","pipe","ignore"]});
    let size=0;const chunks:Buffer[]=[];
    const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Mobile Java lab timeout"));},30_000);
    child.stdout.on("data",(chunk:Buffer)=>{
      size+=chunk.length;
      if(size>4096){child.kill("SIGKILL");reject(Error("Mobile Java response exceeds limit"));}
      else chunks.push(chunk);
    });
    child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("Mobile Java input failed"));});
    child.on("error",()=>{clearTimeout(timer);reject(Error("Mobile Java process failed"));});
    child.on("close",code=>{
      clearTimeout(timer);
      if(code!==0){reject(Error("Mobile Java exchange denied"));return;}
      try{resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));}catch{reject(Error("Invalid Java response"));}
      finally{for(const chunk of chunks)chunk.fill(0);}
    });
    child.stdin.end(stdin);
  });
}

/** Interactive synthetic authorization: Java generates PKCE; only challenge/state cross stdout.
 * The fixture signs with an enrolled test key, never receiving the verifier. */
type JavaLabSession={handle:string;expiresAtMs:number};
type NativeAuthPrepare=(challenge:string,state:string)=>Promise<string[]>;
function runNativeAuthFlowJava(dir:string,port:number,certPath:string,now:number,prepare:NativeAuthPrepare):Promise<JavaLabSession>{
  return new Promise((resolve,reject)=>{
    const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeAuthFlowLabClient",
      "https://127.0.0.1:"+port+NATIVE_EXCHANGE_PATH,certPath,config.clientId,config.redirectUri,config.issuer,String(now)],
      {stdio:["pipe","pipe","ignore"]});
    let output="",size=0,prepared=false;
    let failed=false;
    const fail=()=>{if(failed)return;failed=true;clearTimeout(timer);child.kill("SIGKILL");reject(Error("Native PKCE flow lab denied"));};
    const timer=setTimeout(fail,30_000);
    child.stdout.on("data",(chunk:Buffer)=>{
      size+=chunk.length;if(size>4096){fail();return;}
      output+=chunk.toString("ascii");
      if(!prepared&&output.includes("\n")){
        const index=output.indexOf("\n");
        let challenge:string,state:string;
        try{
          const initial=JSON.parse(output.slice(0,index));
          challenge=initial.codeChallenge;state=initial.state;
          assert.match(challenge,/^[A-Za-z0-9_-]{43}$/);
          assert.match(state,/^[A-Za-z0-9_-]{43}$/);
        }catch{fail();return;}
        output=output.slice(index+1);prepared=true;
        void prepare(challenge,state).then(fields=>{
          if(failed)return;
          assert.equal(fields.length,10);
          assert.ok(fields.every(field=>typeof field==="string"&&!/[\r\n]/.test(field)));
          child.stdin.end(fields.join("\n"));
        }).catch(fail);
      }
    });
    child.stdin.on("error",fail);
    child.on("error",fail);
    child.on("close",code=>{
      clearTimeout(timer);
      if(failed)return;
      if(code!==0||!prepared){fail();return;}
      try{
        const session=JSON.parse(output) as JavaLabSession;
        assert.match(session.handle,/^[A-Za-z0-9_-]{43}$/);
        assert.equal(session.expiresAtMs,now+900_000);
        resolve(session);
      }catch{fail();}finally{output="";}
    });
  });
}

/** F181: exercise the actual pinned Java GPS client over TLS against
 * the native session's MySQL transaction. Synthetic identity only. */
async function gpsOverIsolatedHttps(handle:string,principal:ReturnType<typeof actor>,
  fix:{latitude:number;longitude:number;accuracyMeters:number;capturedAtMs:number},now:number,
  expectedSnapshot:Awaited<ReturnType<typeof readCandidateFieldSnapshot>>,sessionExpiry:number,
  runCommands:(send:(incidentId:number,action:string,revision:number,credential?:string)=>Promise<string>,
    readSnapshot:(credential:string)=>Promise<string>,readIdentity:(credential:string,expected?:string,expiry?:number)=>Promise<string>,
    loseCommandAck:(incidentId:number,action:string,revision:number)=>Promise<void>,
    cancelCommandResponse:(incidentId:number,action:string,revision:number)=>Promise<void>)=>Promise<void>){

  isolatedUrl();
  const dir=mkdtempSync(join(tmpdir(),"axe-gps-tls-"));
  const path="/api/mobile/v1/gps";
  const snapshotPath="/api/mobile/v1/field-snapshot";
  const identityPath="/api/mobile/v1/field-identity";
  let canClose=false;
  const scope=()=>[principal.userId,principal.organizationId,principal.teamId,sessionExpiry,canClose].join(":");
  const commandPath="/api/mobile/v1/incident-command";
  let dropCommandAck=false,commandRequests=0;
  try{
    const keyPath=join(dir,"key.pem"),certPath=join(dir,"cert.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1",
      "-keyout",keyPath,"-out",certPath],{stdio:"ignore",timeout:20_000});
    const cert=readFileSync(certPath);
    compileMobileJava(dir);
    const server=createServer({key:readFileSync(keyPath),cert,minVersion:"TLSv1.2"},async(req,res)=>{
      let body:Uint8Array|undefined;
      try{
        if(req.url===snapshotPath||req.url===identityPath){
          if(req.method!=="GET"||req.headers["transfer-encoding"]!==undefined||
            (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0")||
            req.headers["content-encoding"]!==undefined||req.headersDistinct.authorization?.length!==1)
            throw Error("Snapshot request denied");
          const auth=req.headers.authorization;
          if(typeof auth!=="string"||auth.length!==50||!auth.startsWith("Bearer "))throw Error("Snapshot request denied");
          const value=req.url===identityPath
            ?await readAuthenticatedLabFieldIdentity(auth.slice(7),principal.userId,principal.organizationId,
              principal.deviceId,{store:createMySqlMobileSessionStore(),resolve:async()=>({principal,canClose}),now:()=>now})
            :await readAuthenticatedLabFieldSnapshot(auth.slice(7),principal.userId,
              principal.organizationId,principal.deviceId,{store:createMySqlMobileSessionStore(),
                resolve:async()=>principal,read:readCandidateFieldSnapshot,now:()=>now});
          const response=JSON.stringify(value);
          const size=Buffer.byteLength(response);
          if(size<=0||size>(req.url===identityPath?256:262144))throw Error("Field response too large");
          res.writeHead(200,{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"cache-control":"no-store",
            "content-length":size,"connection":"close"});
          res.end(response);return;
        }
        if((req.url!==path&&req.url!==commandPath)||req.method!=="POST"||
          req.headers["content-type"]!==NATIVE_EXCHANGE_CONTENT_TYPE||
          req.headers["content-encoding"]!==undefined||
          req.headersDistinct.authorization?.length!==1)throw Error("GPS request denied");
        const auth=req.headers.authorization;
        if(typeof auth!=="string"||auth.length!==50||!auth.startsWith("Bearer "))throw Error("GPS request denied");
        body=await readNativeExchangeBody(req,req.headers["content-length"]);
        const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(body);
        if(req.url===commandPath)commandRequests++;
        const result=req.url===commandPath
          ?await executeNativeLabIncidentCommand(auth.slice(7),principal,JSON.parse(raw),now+1)
          :await recordNativeLabPosition(auth.slice(7),principal,JSON.parse(raw),now);
        // Inject loss after the database transaction committed, before any ACK.
        if(req.url===commandPath&&dropCommandAck){dropCommandAck=false;res.destroy();return;}
        const response=JSON.stringify(result);
        res.writeHead(200,{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"cache-control":"no-store",
          "content-length":Buffer.byteLength(response),"connection":"close"});
        res.end(response);
      }catch{
        if(!res.headersSent){res.writeHead(400,{"cache-control":"no-store","connection":"close"});res.end();}
        else res.destroy();
      }finally{body?.fill(0);}
    });
    server.requestTimeout=10_000;server.headersTimeout=5_000;
    server.setTimeout(10_000,socket=>socket.destroy());
    try{
      await new Promise<void>((resolve,reject)=>{
        server.once("error",reject);server.listen(0,"127.0.0.1",()=>resolve());
      });
      const addr=server.address();
      assert.ok(addr&&typeof addr!=="string"&&addr.address==="127.0.0.1");
      const call=(credential:string)=>new Promise<string>((resolve,reject)=>{
        const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeGpsLabClient",
          "https://127.0.0.1:"+addr.port+path,certPath],{stdio:["pipe","pipe","ignore"]});
        const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("GPS Java lab timeout"));},30_000);
        const chunks:Buffer[]=[];let size=0;
        child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>64){child.kill("SIGKILL");reject(Error("GPS response too large"));}else chunks.push(chunk);});
        child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("GPS input failed"));});
        child.on("error",()=>{clearTimeout(timer);reject(Error("GPS Java process failed"));});
        child.on("close",code=>{clearTimeout(timer);if(code!==0){reject(Error("GPS Java request denied"));return;}
          resolve(Buffer.concat(chunks).toString("ascii"));});
        child.stdin.end([credential,fix.latitude,fix.longitude,fix.accuracyMeters,fix.capturedAtMs].join("\n"));
      });
      const readSnapshot=(credential:string)=>new Promise<string>((resolve,reject)=>{
        const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeSnapshotLabClient",
          "https://127.0.0.1:"+addr.port+snapshotPath,certPath],{stdio:["pipe","pipe","ignore"]});
        const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Snapshot Java lab timeout"));},30_000);
        const chunks:Buffer[]=[];let size=0;
        child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>64){child.kill("SIGKILL");reject(Error("Snapshot digest too large"));}else chunks.push(chunk);});
        child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("Snapshot input failed"));});
        child.on("error",()=>{clearTimeout(timer);reject(Error("Snapshot Java process failed"));});
        child.on("close",code=>{clearTimeout(timer);if(code!==0){reject(Error("Snapshot Java request denied"));return;}
          resolve(Buffer.concat(chunks).toString("ascii"));});
        child.stdin.end(credential);
      });
      const readIdentity=(credential:string,expected=scope(),expiry=sessionExpiry)=>new Promise<string>((resolve,reject)=>{
        const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeIdentityLabClient",
          "https://127.0.0.1:"+addr.port+identityPath,certPath],{stdio:["pipe","pipe","ignore"]});
        const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Identity Java lab timeout"));},30_000);
        const chunks:Buffer[]=[];let size=0;
        child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>64){child.kill("SIGKILL");reject(Error("Identity response too large"));}else chunks.push(chunk);});
        child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("Identity input failed"));});
        child.on("error",()=>{clearTimeout(timer);reject(Error("Identity Java process failed"));});
        child.on("close",code=>{clearTimeout(timer);if(code!==0){reject(Error("Identity Java request denied"));return;}
          resolve(Buffer.concat(chunks).toString("ascii"));});
        child.stdin.end([credential,expected,expiry,now].join("\n"));
      });
      await assert.rejects(readIdentity("A".repeat(43)));
      assert.equal(await readIdentity(handle),"PASS");
      await assert.rejects(readIdentity(handle,[principal.userId,principal.organizationId+1,
        principal.teamId,sessionExpiry,canClose].join(":")));
      await assert.rejects(readIdentity(handle,scope(),sessionExpiry+1));
      const previousScope=scope();
      canClose=true;
      await assert.rejects(readIdentity(handle,previousScope));
      assert.equal(await readIdentity(handle),"PASS");
      canClose=false;
      console.log("PASS: pinned Mobile Java authenticated field identity over TLS; exact session and permission scope",MOBILE_JAVA_SOURCE_COMMIT);
      await assert.rejects(readSnapshot("A".repeat(43)));
      const expectedDigest=createHash("sha256").update(JSON.stringify(expectedSnapshot),"utf8").digest("hex");
      assert.equal(await readSnapshot(handle),expectedDigest);
      console.log("PASS: pinned Mobile Java authenticated snapshot over TLS, exact MySQL response",MOBILE_JAVA_SOURCE_COMMIT);
      await assert.rejects(call("A".repeat(43)));
      const attempts=await Promise.allSettled([call(handle),call(handle)]);
      assert.equal(attempts.filter(x=>x.status==="fulfilled"&&x.value==="PASS").length,1);
      assert.equal(attempts.filter(x=>x.status==="rejected").length,1);
      await assert.rejects(call(handle));
      console.log("PASS: pinned Mobile Java GPS over TLS to Central MySQL, replay denied",MOBILE_JAVA_SOURCE_COMMIT);
      const send=(incidentId:number,action:string,revision:number,credential=handle,cancelAfterResponse=false)=>new Promise<string>((resolve,reject)=>{
        const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeNativeIncidentLabClient",
          "https://127.0.0.1:"+addr.port+commandPath,certPath,...(cancelAfterResponse?["cancel-after-response"]:[])],{stdio:["pipe","pipe","ignore"]});
        const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Incident command Java timeout"));},30_000);
        const chunks:Buffer[]=[];let size=0;
        child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>64){child.kill("SIGKILL");reject(Error("Command response too large"));}else chunks.push(chunk);});
        child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("Command input failed"));});
        child.on("error",()=>{clearTimeout(timer);reject(Error("Command Java process failed"));});
        child.on("close",code=>{clearTimeout(timer);if(code!==0){reject(Error("Command Java request denied"));return;}
          resolve(Buffer.concat(chunks).toString("ascii"));});
        child.stdin.end([credential,incidentId,action,revision].join("\n"));
      });
      const loseCommandAck=async(incidentId:number,action:string,revision:number)=>{
        const before=commandRequests;
        dropCommandAck=true;
        try{
          await assert.rejects(send(incidentId,action,revision));
          assert.equal(dropCommandAck,false,"fault must occur after a successful commit");
          assert.equal(commandRequests,before+1,"native transport must not retry POST after connection loss");
        }finally{dropCommandAck=false;}
      };
      const cancelCommandResponse=async(incidentId:number,action:string,revision:number)=>{
        const before=commandRequests;
        await assert.rejects(send(incidentId,action,revision,handle,true));
        assert.equal(commandRequests,before+1,"cancelled native command must not replay its POST");
      };
      await runCommands(send,readSnapshot,readIdentity,loseCommandAck,cancelCommandResponse);
      console.log("PASS: six pinned Mobile Java commands over TLS; revision and synchronized snapshot verified",MOBILE_JAVA_SOURCE_COMMIT);
    }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
  }finally{rmSync(dir,{recursive:true,force:true});}
}

/** Loopback-only CI HTTPS server, ephemeral key, trusted synthetic principal
 * and actual MySQL atomic exchange. Never imported by the application. */
async function exchangeOverIsolatedHttps(input:unknown,principal:ReturnType<typeof actor>,now:number,prepare?:NativeAuthPrepare){
  isolatedUrl();
  const dir=mkdtempSync(join(tmpdir(),"axe-mobile-tls-"));
  try{
    const keyPath=join(dir,"key.pem"),certPath=join(dir,"cert.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1",
      "-keyout",keyPath,"-out",certPath],{stdio:"ignore",timeout:20_000});
    const cert=readFileSync(certPath);
    compileMobileJava(dir);
    const server=createServer({key:readFileSync(keyPath),cert,minVersion:"TLSv1.2"},async(req,res)=>{
      const reject=()=>{res.writeHead(400,{"cache-control":"no-store","connection":"close"});res.end();};
      try{
        if(req.url!==NATIVE_EXCHANGE_PATH||req.headers["content-encoding"]!==undefined){reject();return;}
        const result=await runNativeExchangeStreamLab({
          method:req.method??"",contentType:req.headers["content-type"]??"",
          contentLength:req.headers["content-length"],chunks:req,
        },async()=>principal,now);
        res.writeHead(result.status,{...result.headers,"content-length":Buffer.byteLength(result.body),"connection":"close"});
        res.end(result.body);
      }catch{if(!res.headersSent)reject();else res.destroy();}
    });
    server.requestTimeout=10_000;
    server.headersTimeout=5_000;
    server.setTimeout(10_000,socket=>socket.destroy());
    try{
      await new Promise<void>((resolve,reject)=>{
        server.once("error",reject);server.listen(0,"127.0.0.1",()=>resolve());
      });
      const addr=server.address();
      assert.ok(addr&&typeof addr!=="string"&&addr.address==="127.0.0.1");
      const call=(body:string,trust:boolean)=>new Promise<{status:number;body:string}>((resolve,reject)=>{
        const request=httpsRequest({hostname:"127.0.0.1",port:addr.port,path:NATIVE_EXCHANGE_PATH,
          method:"POST",ca:trust?cert:undefined,rejectUnauthorized:true,agent:false,
          headers:{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"content-length":Buffer.byteLength(body)}},res=>{
          const chunks:Buffer[]=[];
          let size=0;
          res.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>4096){res.destroy();reject(Error("Oversized response"));}else chunks.push(chunk);});
          res.on("error",reject);
          res.on("end",()=>{
            if(res.statusCode===200){
              if(res.headers["cache-control"]!=="no-store"||res.headers["content-type"]!==NATIVE_EXCHANGE_CONTENT_TYPE){
                reject(Error("Invalid response headers"));return;
              }
            }
            resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString("utf8")});
          });
        });
        request.on("error",reject);
        request.setTimeout(10_000,()=>request.destroy(Error("HTTPS test timeout")));
        request.end(body);
      });
      const wire=JSON.stringify(input);
      await assert.rejects(call(wire,false));
      assert.equal((await call("{}",true)).status,400);
      // Java and Node clients share the same one-time grant. First
      // require Java to redeem it, then exercise 11 concurrent replay denials.
      const session=await runMobileJava(dir,addr.port,certPath,input);
      const replays=await Promise.all(Array.from({length:11},()=>call(wire,true)));
      assert.ok(replays.every(x=>x.status===400));
      console.log("PASS: pinned Mobile Java transport over real TLS to Central MySQL",MOBILE_JAVA_SOURCE_COMMIT);
      assert.equal(session.expiresAtMs,now+900_000);
      assert.match(session.handle,/^[A-Za-z0-9_-]{43}$/);
      const generated=prepare?await runNativeAuthFlowJava(dir,addr.port,certPath,now,prepare):null;
      if(generated)console.log("PASS: native-generated PKCE and one-shot callback/proof over Central TLS/MySQL",MOBILE_JAVA_SOURCE_COMMIT);
      return {session,generated};
    }finally{
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
}


async function assertMigration(conn:Connection) {
  for(const [table,requiredIndexes] of [
    ["mobile_registered_devices",["PRIMARY","mobile_registered_devices_user_scope_idx"]],
    ["mobile_authorization_codes",["PRIMARY","mobile_auth_codes_device_idx","mobile_auth_codes_expiry_idx"]],
    ["mobile_sessions",["PRIMARY","mobile_sessions_device_revoked_idx","mobile_sessions_expiry_idx","mobile_sessions_user_org_idx"]],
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

/** Isolated synthetic fixtures: verify the actual single-statement SQL. */
async function checkFieldSnapshot(conn:Connection,now:number){
  const prefix="FS"+randomUUID().replaceAll("-","").slice(0,12);
  const orgs:number[]=[],teamIds:number[]=[],userIds:number[]=[],incidentIds:number[]=[];
  let phase="fixture";
  try {
    for(let n=0;n<2;n++){
      const [org]=await conn.execute<ResultSetHeader>(
        "INSERT INTO organizations (code,name) VALUES (?,?)",[prefix+n,"Synthetic organization"]);
      orgs.push(org.insertId);
      const [team]=await conn.execute<ResultSetHeader>(
        "INSERT INTO teams (code,name,agency,organization_id) VALUES (?,?,?,?)",
        [prefix+n,"Synthetic team","CI",org.insertId]);
      teamIds.push(team.insertId);
      const [user]=await conn.execute<ResultSetHeader>(
        "INSERT INTO users (openId,operational_role,teamId,active) VALUES (?,'agente',?,true)",
        [prefix+n,team.insertId]);
      userIds.push(user.insertId);
    }
    for(let i=0;i<53;i++){
      const n=i===52?1:0;
      const state=i===0||i===1||i===52?"aceita":"concluida";
      const [created]=await conn.execute<ResultSetHeader>(
        "INSERT INTO incidents (code,incident_status,category,address,description,latitude,longitude,assigned_team_id,created_by_user_id) VALUES (?,?,?,?,?,0,0,?,?)",
        [prefix+"-"+i,state,"Synthetic category","Synthetic address","Synthetic description",teamIds[n],userIds[n]]);
      incidentIds.push(created.insertId);
      await conn.execute("INSERT INTO incident_tenant_scopes (incident_id,organization_id) VALUES (?,?)",
        [created.insertId,orgs[n]]);
    }
    // Deliberately inconsistent tenant association must never be returned.
    await conn.execute("UPDATE incident_tenant_scopes SET organization_id=? WHERE incident_id=?",[orgs[1],incidentIds[51]]);
    const binding={userId:userIds[0],teamId:teamIds[0],organizationId:orgs[0],
      deviceId:"CI_FIELD_SNAPSHOT_DEVICE",issuedAtMs:now,expiresAtMs:now+60_000};
    phase="query-and-counts";
    const snapshot=await readCandidateFieldSnapshot(binding);
    assert.equal(snapshot.total,51);
    assert.equal(snapshot.activeCount,2);
    assert.equal(snapshot.rows.length,50);
    assert.ok(snapshot.rows.slice(0,2).every(row=>row.incident.status==="aceita"));
    assert.ok(snapshot.rows.every(row=>row.incident.assignedTeamId===teamIds[0]));
    assert.ok(!snapshot.rows.some(row=>row.incident.id===incidentIds[51]||row.incident.id===incidentIds[52]));
    assert.ok(!("requesterContact" in snapshot.rows[0].incident));
    assert.deepEqual(await readCandidateFieldSnapshot({...binding,organizationId:orgs[1]}),
      {rows:[],total:0,activeCount:0});
    phase="authenticated-snapshot";
    const fixturePrincipal={...actor(binding.deviceId),userId:binding.userId,
      organizationId:binding.organizationId,teamId:binding.teamId};
    const fixtureHash=hashMobileDeviceIdentifier(binding.deviceId);
    const fixtureSessions=createMySqlMobileSessionStore();
    const fixtureCodes=createMySqlMobileCodeStore();
    try{
      await registerApprovedMobileDevice({deviceHash:fixtureHash,userId:binding.userId,
        organizationId:binding.organizationId,teamId:binding.teamId,registeredAtMs:now-1000,revokedAtMs:null});
      // Authenticate the exact field principal using native-generated PKCE and
      // the enrolled test key. Use the resulting session for the ENTIRE field flow.
      const fixtureKey=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
      const fixtureScope={deviceHash:fixtureHash,userId:binding.userId,
        organizationId:binding.organizationId,teamId:binding.teamId};
      await enrollApprovedMobileKey({...fixtureScope,issuedAtMs:now-1},
        fixtureKey.publicKey.export({type:"spki",format:"der"}).toString("base64url"));
      const fixtureProofs=createMySqlDeviceProofStore();
      const grant=await issueMobileAuthorizationCode(fixtureCodes,request,config,fixturePrincipal,now);
      const proof=await issueDeviceProofChallenge(fixtureProofs,{...fixtureScope,codeHash:deviceProofCodeHash(grant.code)},now);
      const baseline={...credentials(grant.code),nonce:proof.nonce,
        signature:sign("sha256",deviceProofMessage(proof),fixtureKey.privateKey).toString("base64url")};
      let fieldCodeHash="";
      const exchanged=await exchangeOverIsolatedHttps(baseline,fixturePrincipal,now+1,async(codeChallenge,state)=>{
        const generatedGrant=await issueMobileAuthorizationCode(fixtureCodes,{...request,codeChallenge,state},config,fixturePrincipal,now);
        fieldCodeHash=deviceProofCodeHash(generatedGrant.code);
        const generatedProof=await issueDeviceProofChallenge(fixtureProofs,{...fixtureScope,codeHash:fieldCodeHash},now);
        const callback=config.redirectUri+"?code="+encodeURIComponent(generatedGrant.code)+"&state="+encodeURIComponent(state)+"&iss="+encodeURIComponent(config.issuer);
        return [callback,generatedProof.nonce,generatedProof.deviceHash,String(generatedProof.userId),
          String(generatedProof.organizationId),String(generatedProof.teamId),generatedProof.codeHash,
          String(generatedProof.issuedAtMs),String(generatedProof.expiresAtMs),
          sign("sha256",deviceProofMessage(generatedProof),fixtureKey.privateKey).toString("base64url")];
      });
      assert.ok(exchanged.generated);
      const session=exchanged.generated;
      assert.notEqual(session.handle,exchanged.session.handle);
      await revokeMobileSession(fixtureSessions,exchanged.session.handle,now+2);
      await assert.rejects(verifyMobileSession(fixtureSessions,exchanged.session.handle,fixturePrincipal,now+2));
      await verifyMobileSession(fixtureSessions,session.handle,fixturePrincipal,now+2);
      const [fieldConsumed]=await conn.execute<RowDataPacket[]>(
        "SELECT consumed_at_ms FROM mobile_device_proof_challenges WHERE code_hash=?",[fieldCodeHash]);
      assert.equal(Number(fieldConsumed[0]?.consumed_at_ms),now+1);
      const deps={store:fixtureSessions,resolve:async()=>fixturePrincipal,
        read:readCandidateFieldSnapshot,now:()=>now+2};
      const authenticated=await readAuthenticatedLabFieldSnapshot(session.handle,binding.userId,binding.organizationId,binding.deviceId,deps);
      assert.deepEqual(authenticated,snapshot);
      phase="native-gps-write";
      const fix={latitude:-27.6,longitude:-48.6,accuracyMeters:12,capturedAtMs:now+2};
      await gpsOverIsolatedHttps(session.handle,fixturePrincipal,fix,now+2,authenticated,session.expiresAtMs,async(send,readSnapshot,readIdentity,loseCommandAck,cancelCommandResponse)=>{
        phase="native-incident-commands";
        // Create two pending assignments without disturbing the snapshot fixtures
        // already verified above. All writes remain in the disposable database.
        for(const id of incidentIds.slice(2,4)){
          await conn.execute("UPDATE incidents SET incident_status='despachada',status_revision=1 WHERE id=?",[id]);
          await conn.execute("INSERT INTO incident_assignments (incident_id,team_id,dispatched_by_user_id,assignment_status) VALUES (?,?,?,'pendente')",
            [id,binding.teamId,binding.userId]);
        }
        const cmd=send;
        // Bypass the Java encoder to exercise the server wire boundary directly.
        // A terminal signed-int revision must be denied before SQL increments it.
        await conn.execute("UPDATE incidents SET status_revision=2147483647 WHERE id=?",[incidentIds[2]]);
        try{
          await assert.rejects(executeNativeLabIncidentCommand(session.handle,fixturePrincipal,
            {incidentId:incidentIds[2],action:"accept",revision:2147483647,note:"Synthetic lab command"},now+1),
            /Comando móvel não autorizado/);
          const [unchanged]=await conn.execute<RowDataPacket[]>(
            "SELECT incident_status,status_revision FROM incidents WHERE id=?",[incidentIds[2]]);
          assert.equal(unchanged[0]?.incident_status,"despachada");
          assert.equal(Number(unchanged[0]?.status_revision),2147483647);
        }finally{
          await conn.execute("UPDATE incidents SET status_revision=1 WHERE id=?",[incidentIds[2]]);
        }
        await assert.rejects(executeNativeLabIncidentCommand(session.handle,fixturePrincipal,
          {incidentId:2147483648,action:"accept",revision:1,note:"Synthetic lab command"},now+1),
          /Comando móvel não autorizado/);
        await assert.rejects(cmd(incidentIds[2],"accept",1,"A".repeat(43)));
        await assert.rejects(cmd(incidentIds[52],"start",1));
        await assert.rejects(cmd(incidentIds[2],"accept",2));
        const accepted=await Promise.allSettled([cmd(incidentIds[2],"accept",1),cmd(incidentIds[2],"accept",1)]);
        assert.equal(accepted.filter(x=>x.status==="fulfilled").length,1);
        const verifyActiveSnapshot=async(status:string,revision:number)=>{
          const view=await readCandidateFieldSnapshot(binding);
          const row=view.rows.find(row=>row.incident.id===incidentIds[2]);
          assert.ok(row,"Active occurrence must appear in the bounded snapshot");
          assert.equal(row.incident.status,status);
          assert.equal(row.incident.statusRevision,revision);
          assert.equal(await readSnapshot(session.handle),createHash("sha256").update(JSON.stringify(view),"utf8").digest("hex"));
        };
        await verifyActiveSnapshot("aceita",2);
        await loseCommandAck(incidentIds[2],"start",2);
        // Reconnect with the SAME PKCE session: verify scope and recover by GET.
        assert.equal(await readIdentity(session.handle),"PASS");
        await verifyActiveSnapshot("em_atendimento",3);
        // Explicit adversarial stale request is rejected; it is not an app retry.
        await assert.rejects(cmd(incidentIds[2],"start",2));
        await verifyActiveSnapshot("em_atendimento",3);
        console.log("PASS: committed command with lost TLS ACK; no implicit POST replay, authenticated read-only reconciliation and stale revision denied.");
        // Android lifecycle expires after the server returns the HTTP status.
        // No stale ACK escapes the Java transport; reconnect via read-only scope.
        await cancelCommandResponse(incidentIds[2],"pause",3);
        assert.equal(await readIdentity(session.handle),"PASS");
        await verifyActiveSnapshot("pausada",4);
        console.log("PASS: lifecycle cancellation after committed HTTPS command; authenticated fresh snapshot, no POST replay.");
        assert.equal(await cmd(incidentIds[2],"resume",4),"PASS");
        await verifyActiveSnapshot("em_atendimento",5);
        await assert.rejects(cmd(incidentIds[2],"pause",3));
        assert.equal(await cmd(incidentIds[2],"close",5),"PASS");
        assert.equal(await cmd(incidentIds[3],"decline",1),"PASS");
        const [states]=await conn.execute<RowDataPacket[]>(
          "SELECT incident_status,status_revision,assigned_team_id FROM incidents WHERE id IN (?,?) ORDER BY id",
          [incidentIds[2],incidentIds[3]]);
        assert.equal(states[0]?.incident_status,"concluida");
        assert.equal(Number(states[0]?.status_revision),6);
        assert.equal(states[1]?.incident_status,"aguardando_despacho");
        assert.equal(states[1]?.assigned_team_id,null);
        const refreshed=await readCandidateFieldSnapshot(binding);
        assert.ok(!refreshed.rows.some(row=>row.incident.id===incidentIds[3]));
        assert.equal(await readSnapshot(session.handle),createHash("sha256").update(JSON.stringify(refreshed),"utf8").digest("hex"));
        // A different grant is revoked while the HTTPS endpoint is still live.
        // Verify the transport refuses subsequent reads AND mutations; retain
        // the original session for the separate revoke-during-read regression.
        const otherGrant=await issueMobileAuthorizationCode(fixtureCodes,request,config,fixturePrincipal,now);
        const revoked=await issueSessionAfterCodeRedemption(fixtureCodes,fixtureSessions,credentials(otherGrant.code),fixturePrincipal,now+1);
        await revokeMobileSession(fixtureSessions,revoked.handle,now+2);
        await assert.rejects(readSnapshot(revoked.handle));
        await assert.rejects(readIdentity(revoked.handle));
        await assert.rejects(cmd(incidentIds[0],"start",1,revoked.handle));
        console.log("PASS: revoked native session denied on both HTTPS field endpoints.");
      });
      console.log("PASS: same native PKCE session authorized identity, GPS, six commands and synchronized field snapshots.");
      await assert.rejects(recordNativeLabPosition(session.handle,fixturePrincipal,fix,now+3));
      // A fresh fix alone does not bypass the durable team cadence.
      await assert.rejects(recordNativeLabPosition(session.handle,fixturePrincipal,{...fix,capturedAtMs:now+1_002},now+1_002));
      const [locationCount]=await conn.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM team_locations WHERE team_id=?",[binding.teamId]);
      assert.equal(Number(locationCount[0]?.total),1);
      await assert.rejects(recordNativeLabPosition(session.handle,{...fixturePrincipal,organizationId:orgs[1]},
        {...fix,capturedAtMs:now+3},now+3));
      await assert.rejects(recordNativeLabPosition(session.handle,fixturePrincipal,
        {...fix,capturedAtMs:now+3,accuracyMeters:251},now+3));
      const [gps]=await conn.execute<RowDataPacket[]>("SELECT last_latitude,last_longitude FROM teams WHERE id=?",[binding.teamId]);
      assert.equal(Number(gps[0]?.last_latitude),fix.latitude);
      assert.equal(Number(gps[0]?.last_longitude),fix.longitude);
      const nextAt=fix.capturedAtMs+20_000;
      await assert.rejects(recordNativeLabPosition(session.handle,fixturePrincipal,{...fix,capturedAtMs:nextAt-1_000},nextAt-1_000));
      assert.deepEqual(await recordNativeLabPosition(session.handle,fixturePrincipal,{...fix,capturedAtMs:nextAt},nextAt),{success:true});
      const [nextCount]=await conn.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM team_locations WHERE team_id=?",[binding.teamId]);
      assert.equal(Number(nextCount[0]?.total),2);
      console.log("PASS: native GPS durable team cadence; concurrent write and 20-second boundary verified.");
      const afterGps={...deps,now:()=>nextAt+1};

      await assert.rejects(readAuthenticatedLabFieldSnapshot(session.handle,binding.userId,orgs[1],binding.deviceId,afterGps));
      // Revoke between query and return: the snapshot must never escape.
      await assert.rejects(readAuthenticatedLabFieldSnapshot(session.handle,binding.userId,binding.organizationId,binding.deviceId,{
        ...afterGps,read:async(scope)=>{
          const rows=await readCandidateFieldSnapshot(scope);
          await revokeMobileSession(fixtureSessions,session.handle,nextAt+1);
          return rows;
        },
      }));
      await assert.rejects(readAuthenticatedLabFieldSnapshot(session.handle,binding.userId,binding.organizationId,binding.deviceId,afterGps));
      await assert.rejects(recordNativeLabPosition(session.handle,fixturePrincipal,
        {...fix,capturedAtMs:nextAt+2},nextAt+2));
      await assert.rejects(executeNativeLabIncidentCommand(session.handle,fixturePrincipal,
        {incidentId:incidentIds[0],action:"start",revision:1,note:"Synthetic lab command"},nextAt+2));
    }finally{
      await conn.execute("DELETE FROM team_locations WHERE team_id=?",[binding.teamId]);
      await conn.execute("DELETE FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",[binding.teamId]);
      await conn.execute("DELETE FROM mobile_device_proof_challenges WHERE device_hash=?",[fixtureHash]);
      await conn.execute("DELETE FROM mobile_device_keys WHERE device_hash=?",[fixtureHash]);
      await conn.execute("DELETE FROM mobile_sessions WHERE device_hash=?",[fixtureHash]);
      await conn.execute("DELETE FROM mobile_authorization_codes WHERE device_hash=?",[fixtureHash]);
      await conn.execute("DELETE FROM mobile_registered_devices WHERE device_hash=?",[fixtureHash]);
    }
    phase="cursor-snapshot-concurrent-inserts";
    const scope={userId:binding.userId,tenantId:binding.organizationId,teamId:binding.teamId,
      sessionHash:createHash("sha256").update(prefix).digest("hex")};
    const pageInput={pageSize:10,sortOrder:"newest" as const};
    const [originalRows]=await conn.execute<RowDataPacket[]>(
      "SELECT i.id FROM incidents i INNER JOIN incident_tenant_scopes s ON s.incident_id=i.id WHERE s.organization_id=? AND i.assigned_team_id=? ORDER BY i.created_at DESC,i.id ASC",
      [scope.tenantId,scope.teamId]);
    const expectedIds=originalRows.map(row=>Number(row.id));
    assert.ok(expectedIds.length>10);
    let page=await listIncidentsForTenantSnapshotCandidate(pageInput,async()=>scope);
    assert.deepEqual(page.rows.map(row=>row.incident.id),expectedIds.slice(0,10));
    assert.equal(page.total,expectedIds.length);
    assert.ok(page.nextCursor);
    const writers:Connection[]=[];
    try{
      for(let n=0;n<4;n++)writers.push(await mysql.createConnection(isolatedUrl()));
      const outcomes=await Promise.allSettled(writers.map(async(writer,n)=>{
        for(let i=n;i<101;i+=writers.length){
          const [created]=await writer.execute<ResultSetHeader>(
            "INSERT INTO incidents (code,incident_status,category,address,description,latitude,longitude,assigned_team_id,created_by_user_id,created_at) VALUES (?,'concluida',?,?,?,0,0,?,?,DATE_ADD(NOW(), INTERVAL 1 DAY))",
            [prefix+"-cursor-"+i,"Synthetic category","Synthetic address","Synthetic description",scope.teamId,scope.userId]);
          incidentIds.push(created.insertId);
          await writer.execute("INSERT INTO incident_tenant_scopes (incident_id,organization_id) VALUES (?,?)",
            [created.insertId,scope.tenantId]);
        }
      }));
      for(const outcome of outcomes)if(outcome.status==="rejected")throw outcome.reason;
    }finally{
      await Promise.all(writers.map(writer=>writer.end()));
    }
    await assert.rejects(listIncidentsForTenantSnapshotCandidate(pageInput,async()=>({...scope,tenantId:orgs[1]}),page.nextCursor!));
    await assert.rejects(listIncidentsForTenantSnapshotCandidate({...pageInput,search:"changed"},async()=>scope,page.nextCursor!));
    const seen=page.rows.map(row=>row.incident.id);
    while(page.nextCursor){
      page=await listIncidentsForTenantSnapshotCandidate(pageInput,async()=>scope,page.nextCursor);
      assert.equal(page.total,expectedIds.length);
      seen.push(...page.rows.map(row=>row.incident.id));
    }
    assert.deepEqual(seen,expectedIds);
    assert.equal(new Set(seen).size,expectedIds.length);
    console.log("PASS: frozen incident membership/order across 101 concurrent MySQL inserts, tenant and filter cursor mismatch denied.");
    phase="inactive-team";
    await conn.execute("UPDATE teams SET active=false WHERE id=?",[teamIds[0]]);
    assert.deepEqual(await readCandidateFieldSnapshot(binding),{rows:[],total:0,activeCount:0});
    console.log("PASS: single-statement field snapshot — bounded rows, full counts, tenant isolation and inactive team.");
  } catch(error) {
    // Safe diagnostic: report a fixed phase and allowlisted SQL error code only.
    const e=error as {code?:unknown;cause?:{code?:unknown}};
    const code=e?.cause?.code??e?.code;
    console.error("Field snapshot phase:",phase,"code:",typeof code==="string"&&/^(ER_[A-Z0-9_]+|ERR_ASSERTION)$/.test(code)?code:"UNKNOWN");
    throw error;
  } finally {
    for(const id of incidentIds)await conn.execute("DELETE FROM incidents WHERE id=?",[id]);
    for(const id of userIds)await conn.execute("DELETE FROM users WHERE id=?",[id]);
    for(const id of teamIds)await conn.execute("DELETE FROM teams WHERE id=?",[id]);
    for(const id of orgs)await conn.execute("DELETE FROM organizations WHERE id=?",[id]);
  }
}

/** #266: exercise the real legacy write transaction in disposable MySQL.
 * Two synthetic tenants; no operational routes, GPS devices or session gates are changed.
 */
async function checkLegacyGpsDedup(conn:Connection,now:number){
  const prefix="GD"+randomUUID().replaceAll("-","").slice(0,12);
  const orgIds:number[]=[],teamIds:number[]=[],userIds:number[]=[];
  const second=Math.floor(now/1000)*1000;
  try{
    for(let n=0;n<2;n++){
      const [org]=await conn.execute<ResultSetHeader>("INSERT INTO organizations (code,name) VALUES (?,?)",
        [prefix+n,"Synthetic GPS tenant"]);
      orgIds.push(org.insertId);
      const [team]=await conn.execute<ResultSetHeader>(
        "INSERT INTO teams (code,name,agency,organization_id) VALUES (?,?,?,?)",
        [prefix+n,"Synthetic GPS team","CI",org.insertId]);
      teamIds.push(team.insertId);
      const [user]=await conn.execute<ResultSetHeader>(
        "INSERT INTO users (openId,operational_role,teamId,active) VALUES (?,'agente',?,true)",
        [prefix+n,team.insertId]);
      userIds.push(user.insertId);
    }
    const fix=(n:number,time:number)=>({
      teamId:teamIds[n],userId:userIds[n],latitude:0.01,longitude:0.02,
      accuracyMeters:10,capturedAt:new Date(time),
    });
    const verify=async(n:number,expectedSeconds:number[])=>{
      const [points]=await conn.execute<RowDataPacket[]>(
        "SELECT UNIX_TIMESTAMP(captured_at) AS capturedSeconds FROM team_locations WHERE team_id=? ORDER BY captured_at,id",[teamIds[n]]);
      assert.deepEqual(points.map(point=>Number(point.capturedSeconds)),expectedSeconds);
      const [audit]=await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total, SUM(JSON_CONTAINS_PATH(after_data,'one','$.latitude','$.longitude')) AS rawCoordinates FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",
        [teamIds[n]]);
      assert.equal(Number(audit[0]?.total),expectedSeconds.length);
      assert.equal(Number(audit[0]?.rawCoordinates??0),0);
      const [team]=await conn.execute<RowDataPacket[]>(
        "SELECT UNIX_TIMESTAMP(last_location_at) AS lastSeconds FROM teams WHERE id=?",[teamIds[n]]);
      assert.equal(Number(team[0]?.lastSeconds),expectedSeconds.at(-1));
    };
    // Concurrent attempts in the same persisted second MUST have only one winner.
    const outcomes=await Promise.allSettled(Array.from({length:16},(_,i)=>recordTeamLocation(fix(0,second+(i%8)*101))));
    for(const outcome of outcomes)if(outcome.status==="rejected")throw outcome.reason;
    await verify(0,[second/1000]);
    await recordTeamLocation(fix(0,second));
    await recordTeamLocation(fix(0,second-1000));
    await recordTeamLocation(fix(0,second+999));
    await verify(0,[second/1000]);
    await recordTeamLocation(fix(1,second));
    await verify(1,[second/1000]);
    // A failed history insert must roll back the conditional team advancement.
    await assert.rejects(recordTeamLocation({...fix(0,second+1000),userId:-1}));
    await verify(0,[second/1000]);
    await recordTeamLocation(fix(0,second+1000));
    await verify(0,[second/1000,second/1000+1]);
    await verify(1,[second/1000]);
    console.log("PASS: legacy GPS durable team watermark; 16 concurrent same-second requests, replay/out-of-order no-op, tenant independence, rollback, and sanitized audit.");
  }finally{
    for(const id of teamIds){
      await conn.execute("DELETE FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",[id]);
      await conn.execute("DELETE FROM team_locations WHERE team_id=?",[id]);
    }
    for(const id of userIds)await conn.execute("DELETE FROM users WHERE id=?",[id]);
    for(const id of teamIds)await conn.execute("DELETE FROM teams WHERE id=?",[id]);
    for(const id of orgIds)await conn.execute("DELETE FROM organizations WHERE id=?",[id]);
  }
}

/** Real TLS/Java/MySQL test of the exact new Mobile candidate, not an APK or route. */
async function checkSequencedMobileTls(conn:Connection,scope:{
  handle:string;principal:ReturnType<typeof actor>;sessionHash:string;issuedAtMs:number;
},first:number){
  const dir=mkdtempSync(join(tmpdir(),"axe-sequenced-gps-tls-"));
  try{
    const file=MOBILE_SEQUENCED_GPS_JAVA;
    const source=Buffer.from(file.source,"utf8");
    assert.equal(createHash("sha1").update("blob "+source.length+"\0").update(source).digest("hex"),file.sha);
    const javaPath=join(dir,file.name);
    writeFileSync(javaPath,source);
    execFileSync("javac",["-encoding","UTF-8","-d",dir,javaPath],{stdio:"ignore",timeout:30_000});
    const keyPath=join(dir,"key.pem"),certPath=join(dir,"cert.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1",
      "-keyout",keyPath,"-out",certPath],{stdio:"ignore",timeout:20_000});
    const path="/api/mobile/v1/gps";
    const bodyHashes:string[]=[],sequences:number[]=[],receiptCounts:number[]=[];
    let postCount=0,ackLost=false;
    const server=createServer({key:readFileSync(keyPath),cert:readFileSync(certPath),minVersion:"TLSv1.2"},async(req,res)=>{
      let body:Uint8Array|undefined;
      try{
        if(req.url!==path||req.method!=="POST"||
          req.headers["content-type"]!==NATIVE_EXCHANGE_CONTENT_TYPE||
          req.headers["content-encoding"]!==undefined||
          req.headersDistinct.authorization?.length!==1||
          req.headers.authorization!=="Bearer "+scope.handle)throw Error("Sequenced lab denied");
        postCount++;
        if(postCount>3)throw Error("Unexpected additional retry");
        body=await readNativeExchangeBody(req,req.headers["content-length"]);
        const json=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(body));
        bodyHashes.push(createHash("sha256").update(body).digest("hex"));
        sequences.push(json.sequence);
        const clock=first+(postCount===1?0:postCount===2?1:20_000);
        const result=await recordSequencedNativeLabPosition(scope.handle,scope.principal,json,clock);
        const [rows]=await conn.execute<RowDataPacket[]>(
          "SELECT COUNT(*) AS total FROM mobile_gps_receipts WHERE session_hash=?",[scope.sessionHash]);
        receiptCounts.push(Number(rows[0]?.total));
        if(postCount===1){ackLost=true;res.destroy();return;}
        const response=JSON.stringify(result);
        res.writeHead(200,{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"cache-control":"no-store",
          "content-length":Buffer.byteLength(response),"connection":"close"});
        res.end(response);
      }catch{
        if(!res.headersSent){res.writeHead(400,{"cache-control":"no-store","connection":"close"});res.end();}
        else res.destroy();
      }finally{body?.fill(0);}
    });
    server.requestTimeout=10_000;server.headersTimeout=5_000;
    server.setTimeout(10_000,socket=>socket.destroy());
    try{
      await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",()=>resolve());});
      const addr=server.address();
      assert.ok(addr&&typeof addr!=="string"&&addr.address==="127.0.0.1");
      const output=await new Promise<string>((resolve,reject)=>{
        const child=spawn("java",["-cp",dir,"com.axesistemas.axedespacho.AxeSequencedGpsLabClient",
          "https://127.0.0.1:"+addr.port+path,certPath],{stdio:["pipe","pipe","ignore"]});
        const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Sequenced GPS Java timeout"));},30_000);
        const chunks:Buffer[]=[];let size=0;
        child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>64){child.kill("SIGKILL");reject(Error("GPS output too large"));}else chunks.push(chunk);});
        child.stdin.on("error",()=>{child.kill("SIGKILL");reject(Error("GPS input failed"));});
        child.on("error",()=>{clearTimeout(timer);reject(Error("GPS process failed"));});
        child.on("close",code=>{clearTimeout(timer);if(code!==0){reject(Error("GPS sequence not confirmed"));return;}
          resolve(Buffer.concat(chunks).toString("ascii"));});
        child.stdin.end([scope.handle,first,scope.issuedAtMs+MOBILE_SESSION_TTL_MS].join("\n"));
      });
      assert.equal(output,"PASS");
      assert.equal(ackLost,true);
      assert.equal(postCount,3,"one explicit retry and one new observation");
      assert.deepEqual(sequences,[1,1,2]);
      assert.deepEqual(receiptCounts,[1,1,2]);
      assert.equal(bodyHashes[0],bodyHashes[1],"lost ACK must resend identical bytes");
      assert.notEqual(bodyHashes[1],bodyHashes[2],"new sample must use a new sequence and key");
      const [rows]=await conn.execute<RowDataPacket[]>(
        "SELECT sequence_no,idempotency_hash FROM mobile_gps_receipts WHERE session_hash=? ORDER BY sequence_no",[scope.sessionHash]);
      assert.deepEqual(rows.map(r=>Number(r.sequence_no)),[1,2]);
      assert.notEqual(rows[0]?.idempotency_hash,rows[1]?.idempotency_hash);
      console.log("PASS: pinned Mobile sequenced GPS over real TLS/MySQL; lost ACK, byte-exact explicit retry, receipts 1/1/2 and next sequence",MOBILE_SEQUENCED_GPS_JAVA_COMMIT);
    }finally{
      server.closeAllConnections();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
}

/** #266: durable sequenced GPS candidate, using disposable real MySQL only. */
async function checkSequencedGps(conn:Connection,now:number){
  const prefix="GS"+randomUUID().replaceAll("-","").slice(0,12);
  const orgIds:number[]=[],teamIds:number[]=[],userIds:number[]=[],deviceHashes:string[]=[];
  const base=Math.floor(now/1000)*1000;
  const store=createMySqlMobileSessionStore();
  const newKey=()=>randomBytes(32).toString("base64url");
  const hash=(value:string)=>createHash("sha256").update(value,"ascii").digest("hex");
  let constraint=false;
  try{
    for(let n=0;n<2;n++){
      const [org]=await conn.execute<ResultSetHeader>("INSERT INTO organizations (code,name) VALUES (?,?)",
        [prefix+n,"Synthetic sequenced GPS tenant"]);
      orgIds.push(org.insertId);
      const [team]=await conn.execute<ResultSetHeader>(
        "INSERT INTO teams (code,name,agency,organization_id) VALUES (?,?,?,?)",
        [prefix+n,"Synthetic sequenced GPS team","CI",org.insertId]);
      teamIds.push(team.insertId);
      const [user]=await conn.execute<ResultSetHeader>(
        "INSERT INTO users (openId,operational_role,teamId,active) VALUES (?,'agente',?,true)",
        [prefix+n,team.insertId]);
      userIds.push(user.insertId);
    }
    async function newDevice(n:number){
      const deviceId="CI_GPS_"+randomUUID().replaceAll("-","");
      const principal={...actor(deviceId),userId:userIds[n],organizationId:orgIds[n],teamId:teamIds[n]};
      const deviceHash=hashMobileDeviceIdentifier(deviceId);
      deviceHashes.push(deviceHash);
      await registerApprovedMobileDevice({deviceHash,userId:principal.userId,
        organizationId:principal.organizationId,teamId:principal.teamId,registeredAtMs:base-2000,revokedAtMs:null});
      return {principal,deviceHash};
    }
    async function newSession(device:Awaited<ReturnType<typeof newDevice>>,issuedAtMs:number){
      const handle=newKey();
      const sessionHash=hash(handle);
      await store.create({sessionHash,deviceHash:device.deviceHash,userId:device.principal.userId,
        organizationId:device.principal.organizationId,teamId:device.principal.teamId,
        issuedAtMs,expiresAtMs:issuedAtMs+MOBILE_SESSION_TTL_MS,revokedAtMs:null});
      return {...device,handle,sessionHash,issuedAtMs};
    }
    const firstDevice=await newDevice(0);
    const first=await newSession(firstDevice,base-1000);
    const otherTenant=await newSession(await newDevice(1),base-1000);
    const otherDevice=await newSession(await newDevice(0),base-1000);
    const captured=(sequence:number,idempotencyKey:string,capturedAtMs:number)=>({
      sequence,idempotencyKey,latitude:0.01,longitude:0.02,accuracyMeters:10,capturedAtMs});
    const send=(scope:typeof first,raw:unknown,at:number)=>
      recordSequencedNativeLabPosition(scope.handle,scope.principal,raw,at);
    const key1=newKey();
    const firstFix=captured(1,key1,base);
    const secondFix=captured(3,newKey(),base+20_000);
    const failedFix=captured(4,newKey(),base+60_000);
    const count=async(teamId:number,expected:number)=>{
      const [rows]=await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM team_locations WHERE team_id=?",[teamId]);
      const [audits]=await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total, SUM(JSON_CONTAINS_PATH(after_data,'one','$.latitude','$.longitude','$.idempotencyKey')) AS privateData FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",[teamId]);
      const [receipts]=await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM mobile_gps_receipts WHERE team_id=?",[teamId]);
      assert.equal(Number(rows[0]?.total),expected);
      assert.equal(Number(audits[0]?.total),expected);
      assert.equal(Number(audits[0]?.privateData??0),0);
      assert.equal(Number(receipts[0]?.total),expected);
    };
    const ok={success:true};
    // First request and 15 identical concurrent retries all receive the same
    // receipt; an independent observer connection sees exactly one committed write.
    const responses=await Promise.allSettled(Array.from({length:16},()=>send(first,firstFix,base)));
    for(const response of responses){
      assert.equal(response.status,"fulfilled");
      if(response.status==="fulfilled")assert.deepEqual(response.value,ok);
    }
    await count(teamIds[0],1);
    await assert.rejects(send(first,{...firstFix,sequence:0},base));
    await assert.rejects(send(first,{...firstFix,sequence:1.5},base));
    await assert.rejects(send(first,{...firstFix,idempotencyKey:"invalid"},base));
    await assert.rejects(send(first,{...firstFix,latitude:0.03},base));
    await assert.rejects(send(first,{...firstFix,sequence:2},base));
    await assert.rejects(send(first,{...firstFix,idempotencyKey:newKey()},base));
    await assert.rejects(recordSequencedNativeLabPosition(first.handle,otherTenant.principal,firstFix,base));
    await assert.rejects(recordSequencedNativeLabPosition(first.handle,otherDevice.principal,firstFix,base));
    assert.deepEqual(await send(otherTenant,firstFix,base),ok);
    await count(teamIds[1],1);
    assert.deepEqual(await send(first,secondFix,base+20_000),ok);
    // Lost acknowledgement after a newer fix: old exact receipt can be
    // acknowledged within the authorized session, but cannot persist again.
    assert.deepEqual(await send(first,firstFix,base+45_000),ok);
    await assert.rejects(send(first,captured(2,newKey(),base+45_000),base+45_000));
    await assert.rejects(send(first,captured(3,newKey(),base+45_000),base+45_000));
    await assert.rejects(send(first,captured(5,newKey(),base+19_000),base+45_000));
    // Once this session opts into sequencing, the legacy four-field lab API
    // cannot bypass its ledger, even when the team timing would allow a write.
    await assert.rejects(recordNativeLabPosition(first.handle,first.principal,
      {latitude:0.01,longitude:0.02,accuracyMeters:10,capturedAtMs:base+45_000},base+45_000));
    await count(teamIds[0],2);
    // Force the final receipt INSERT to fail after history/watermark/audit.
    // Only the throwaway schema is changed; retry after rollback must work.
    await conn.query("ALTER TABLE mobile_gps_receipts ADD CONSTRAINT ci_gps_fail_four CHECK (sequence_no <> 4)");
    constraint=true;
    await assert.rejects(send(first,failedFix,base+60_000));
    await count(teamIds[0],2);
    const [watermark]=await conn.execute<RowDataPacket[]>(
      "SELECT UNIX_TIMESTAMP(last_location_at) AS lastSeconds FROM teams WHERE id=?",[teamIds[0]]);
    assert.equal(Number(watermark[0]?.lastSeconds),base/1000+20);
    await conn.query("ALTER TABLE mobile_gps_receipts DROP CHECK ci_gps_fail_four");
    constraint=false;
    assert.deepEqual(await send(first,failedFix,base+60_000),ok);
    await count(teamIds[0],3);
    // Another device in the same team has an independent sequence but cannot
    // evade the existing shared team cadence/watermark.
    await assert.rejects(send(otherDevice,captured(1,key1,base+60_000),base+60_000));
    assert.deepEqual(await send(otherDevice,captured(1,key1,base+80_000),base+80_000),ok);
    await count(teamIds[0],4);
    await revokeMobileSession(store,first.handle,base+90_000);
    await assert.rejects(send(first,failedFix,base+90_001));
    const renewed=await newSession(firstDevice,base+90_001);
    assert.deepEqual(await send(renewed,captured(1,key1,base+100_000),base+100_000),ok);
    await count(teamIds[0],5);
    await count(teamIds[1],1);
    await assert.rejects(send(otherTenant,firstFix,base+MOBILE_SESSION_TTL_MS));
    const [ledger]=await conn.execute<RowDataPacket[]>(
      "SELECT sequence_no,idempotency_hash,payload_hash FROM mobile_gps_receipts WHERE session_hash=? ORDER BY sequence_no",[first.sessionHash]);
    assert.deepEqual(ledger.map(row=>Number(row.sequence_no)),[1,3,4]);
    for(const row of ledger){
      assert.match(String(row.idempotency_hash),/^[a-f0-9]{64}$/);
      assert.match(String(row.payload_hash),/^[a-f0-9]{64}$/);
      assert.notEqual(row.idempotency_hash,key1);
    }
    console.log("PASS: sequenced GPS MySQL receipt; 16 identical concurrent requests/one write, payload/key/sequence conflicts, delayed exact ACK, no downgrade, rollback, device/team/session isolation, revocation and expiry.");
    const native=await newSession(firstDevice,base+110_000);
    await checkSequencedMobileTls(conn,native,base+120_000);
    await count(teamIds[0],7);
    await count(teamIds[1],1);
  }finally{
    if(constraint)await conn.query("ALTER TABLE mobile_gps_receipts DROP CHECK ci_gps_fail_four").catch(()=>{});
    for(const id of teamIds){
      await conn.execute("DELETE FROM mobile_gps_receipts WHERE team_id=?",[id]);
      await conn.execute("DELETE FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",[id]);
      await conn.execute("DELETE FROM team_locations WHERE team_id=?",[id]);
    }
    for(const hash of deviceHashes){
      await conn.execute("DELETE FROM mobile_sessions WHERE device_hash=?",[hash]);
      await conn.execute("DELETE FROM mobile_registered_devices WHERE device_hash=?",[hash]);
    }
    for(const id of userIds)await conn.execute("DELETE FROM users WHERE id=?",[id]);
    for(const id of teamIds)await conn.execute("DELETE FROM teams WHERE id=?",[id]);
    for(const id of orgIds)await conn.execute("DELETE FROM organizations WHERE id=?",[id]);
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
  const hashes=[firstHash,secondHash];
  const codeStore=createMySqlMobileCodeStore();
  const sessionStore=createMySqlMobileSessionStore();
  let transactionOpen=false;
  try {
    const [identity]=await observer.query<RowDataPacket[]>("SELECT DATABASE() AS db");
    assert.equal(identity[0]?.db,"dispatch_mobile_auth_ci");
    await assertMigration(observer);
    // Candidate fixture: intentionally not a production migration.
    await observer.query(`CREATE TABLE mobile_device_proof_challenges (
      nonce_hash varchar(64) NOT NULL PRIMARY KEY,
      code_hash varchar(64) NOT NULL,
      device_hash varchar(64) NOT NULL,
      user_id int NOT NULL, organization_id int NOT NULL, team_id int NOT NULL,
      issued_at_ms bigint NOT NULL, expires_at_ms bigint NOT NULL, consumed_at_ms bigint NULL,
      UNIQUE KEY mobile_proof_code_unique (code_hash),
      KEY mobile_proof_device_idx (device_hash), KEY mobile_proof_expiry_idx (expires_at_ms)
    ) ENGINE=InnoDB`);
    await observer.query(`CREATE TABLE mobile_device_keys (
      device_hash varchar(64) NOT NULL PRIMARY KEY,
      public_key_spki varchar(256) NOT NULL,
      key_hash varchar(64) NOT NULL UNIQUE,
      enrolled_at_ms bigint NOT NULL
    ) ENGINE=InnoDB`);
    // #266 receipt table is a reviewed candidate, applied ONLY here in disposable CI.
    await observer.query(`CREATE TABLE mobile_gps_receipts (
      session_hash varchar(64) NOT NULL, device_hash varchar(64) NOT NULL,
      organization_id int NOT NULL, team_id int NOT NULL, sequence_no int NOT NULL,
      idempotency_hash varchar(64) NOT NULL, payload_hash varchar(64) NOT NULL,
      expires_at_ms bigint NOT NULL,
      PRIMARY KEY (session_hash,device_hash,organization_id,team_id,sequence_no),
      UNIQUE KEY mobile_gps_receipts_key_unique (session_hash,device_hash,organization_id,team_id,idempotency_hash),
      KEY mobile_gps_receipts_expiry_idx (expires_at_ms)
    ) ENGINE=InnoDB`);
    await checkFieldSnapshot(observer,now);
    await checkSequencedGps(observer,now);
    await checkLegacyGpsDedup(observer,now);

    for(const deviceHash of hashes) {
      const record:RegisteredMobileDevice={
        deviceHash,userId:31,organizationId:44,teamId:55,
        registeredAtMs:now-10_000,revokedAtMs:null,
      };
      await registerApprovedMobileDevice(record);
    }

    const first=actor(firstId);
    const second=actor(secondId);
    await assert.rejects(registerApprovedMobileDevice({
      deviceHash:firstHash,userId:31,organizationId:44,teamId:55,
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
    assert.equal(verified.organizationId,44);
    assert.equal(verified.teamId,55);
    const [sessionRecords]=await observer.execute<RowDataPacket[]>(
      "SELECT session_hash,device_hash FROM mobile_sessions WHERE device_hash = ?",[firstHash]
    );
    assert.equal(sessionRecords.length,1);
    assert.match(String(sessionRecords[0].session_hash),/^[0-9a-f]{64}$/);
    assert.notEqual(sessionRecords[0].session_hash,native.handle);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,{...first,teamId:999},now+350));
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,first,native.expiresAtMs));

    // Actual MySQL proof adapter, separate from the mock used by Vitest.
    const proofs=createMySqlDeviceProofStore();
    const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"});

    const firstKeyScope={deviceHash:firstHash,userId:31,organizationId:44,teamId:55,issuedAtMs:now+355};
    const secondKeyScope={...firstKeyScope,deviceHash:secondHash};
    const spki=key.publicKey.export({type:"spki",format:"der"}).toString("base64url");
    await enrollApprovedMobileKey(firstKeyScope,spki);
    await assert.rejects(enrollApprovedMobileKey(firstKeyScope,spki));
    await assert.rejects(enrollApprovedMobileKey(secondKeyScope,spki));
    await assert.rejects(loadApprovedMobileKey({...firstKeyScope,teamId:999}));
    const approval=await loadApprovedMobileKey(firstKeyScope);
    assert.equal(approval.publicKeySpki,spki);
    const otherKey=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    await enrollApprovedMobileKey(secondKeyScope,otherKey.publicKey.export({type:"spki",format:"der"}).toString("base64url"));
    const grant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+360);
    const scope={deviceHash:firstHash,userId:31,organizationId:44,teamId:55,
      codeHash:deviceProofCodeHash(grant.code)};
    const challenge=await issueDeviceProofChallenge(proofs,scope,now+361);
    await assert.rejects(issueDeviceProofChallenge(proofs,scope,now+362));
    const [proofRows]=await observer.execute<RowDataPacket[]>(
      "SELECT nonce_hash,consumed_at_ms FROM mobile_device_proof_challenges WHERE code_hash=?", [scope.codeHash]);
    assert.equal(proofRows.length,1);
    assert.match(String(proofRows[0].nonce_hash),/^[0-9a-f]{64}$/);
    assert.notEqual(proofRows[0].nonce_hash,challenge.nonce);
    const signature=sign("sha256",deviceProofMessage(challenge),key.privateKey).toString("base64url");
    const proofAttempts=await Promise.allSettled(Array.from({length:12},()=>
      verifyAndConsumeDeviceProof(proofs,challenge.nonce,signature,scope,approval,now+363)));
    assert.equal(proofAttempts.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(proofAttempts.filter(x=>x.status==="rejected").length,11);
    const [spentProof]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_device_proof_challenges WHERE code_hash=?", [scope.codeHash]);
    assert.equal(Number(spentProof[0]?.consumed_at_ms),now+363);
    await assert.rejects(verifyAndConsumeDeviceProof(proofs,challenge.nonce,signature,scope,approval,now+364));
    // A spent PKCE code cannot acquire a new proof.
    await redeemMobileAuthorizationCode(codeStore,credentials(grant.code),first,now+365);
    await assert.rejects(issueDeviceProofChallenge(proofs,scope,now+366));
    const revocable=await issueMobileAuthorizationCode(codeStore,request,config,second,now+380);
    const secondScope={...scope,deviceHash:secondHash,codeHash:deviceProofCodeHash(revocable.code)};
    const secondProof=await issueDeviceProofChallenge(proofs,secondScope,now+381);
    const secondSignature=sign("sha256",deviceProofMessage(secondProof),otherKey.privateKey).toString("base64url");
    const secondApproval=await loadApprovedMobileKey({...secondKeyScope,issuedAtMs:now+382});
    const exchangeGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+383);
    const exchangeScope={...scope,codeHash:deviceProofCodeHash(exchangeGrant.code)};
    const exchangeProof=await issueDeviceProofChallenge(proofs,exchangeScope,now+384);
    const exchangeInput={...credentials(exchangeGrant.code),nonce:exchangeProof.nonce,
      signature:sign("sha256",deviceProofMessage(exchangeProof),key.privateKey).toString("base64url")};
    let nativeCodeHash="";
    const exchange=await exchangeOverIsolatedHttps(exchangeInput,first,now+385,async(codeChallenge,state)=>{
      const generatedGrant=await issueMobileAuthorizationCode(codeStore,{...request,codeChallenge,state},config,first,now+383);
      nativeCodeHash=deviceProofCodeHash(generatedGrant.code);
      const generatedProof=await issueDeviceProofChallenge(proofs,{...scope,codeHash:nativeCodeHash},now+384);
      const callback=config.redirectUri+"?code="+encodeURIComponent(generatedGrant.code)+"&state="+encodeURIComponent(state)+"&iss="+encodeURIComponent(config.issuer);
      return [callback,generatedProof.nonce,generatedProof.deviceHash,String(generatedProof.userId),
        String(generatedProof.organizationId),String(generatedProof.teamId),generatedProof.codeHash,
        String(generatedProof.issuedAtMs),String(generatedProof.expiresAtMs),
        sign("sha256",deviceProofMessage(generatedProof),key.privateKey).toString("base64url")];
    });
    const result=exchange.session;
    await verifyMobileSession(sessionStore,result.handle,first,now+386);
    assert.ok(exchange.generated);
    const generatedSession=exchange.generated;
    await verifyMobileSession(sessionStore,generatedSession.handle,first,now+386);
    assert.notEqual(generatedSession.handle,result.handle);
    const [nativeConsumed]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_authorization_codes WHERE code_hash=?",[nativeCodeHash]);
    assert.equal(Number(nativeConsumed[0]?.consumed_at_ms),now+385);
    const [nativeProofConsumed]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_device_proof_challenges WHERE code_hash=?",[nativeCodeHash]);
    assert.equal(Number(nativeProofConsumed[0]?.consumed_at_ms),now+385);
    const failedGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+387);
    const failedScope={...scope,codeHash:deviceProofCodeHash(failedGrant.code)};
    const failedProof=await issueDeviceProofChallenge(proofs,failedScope,now+388);
    const failedInput={...credentials(failedGrant.code),nonce:failedProof.nonce,
      signature:sign("sha256",deviceProofMessage(failedProof),otherKey.privateKey).toString("base64url")};
    await assert.rejects(issueAtomicProofBoundLabSession(failedInput,first,now+389));
    const [spentCode]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_authorization_codes WHERE code_hash=?", [failedScope.codeHash]);
    assert.equal(Number(spentCode[0]?.consumed_at_ms),now+389);
    const [spentFailedProof]=await observer.execute<RowDataPacket[]>(
      "SELECT consumed_at_ms FROM mobile_device_proof_challenges WHERE code_hash=?", [failedScope.codeHash]);
    assert.equal(Number(spentFailedProof[0]?.consumed_at_ms),now+389);
    const correctSignature=sign("sha256",deviceProofMessage(failedProof),key.privateKey).toString("base64url");
    await assert.rejects(issueAtomicProofBoundLabSession({...failedInput,signature:correctSignature},first,now+390));
    const [afterAtomic]=await observer.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM mobile_sessions WHERE device_hash=?", [firstHash]);
    assert.equal(Number(afterAtomic[0]?.count),3);
    // Preserve the original concurrent redemption test on a separate grant.
    const raceGrant=await issueMobileAuthorizationCode(codeStore,request,config,first,now+391);
    const raceProof=await issueDeviceProofChallenge(proofs,{...scope,codeHash:deviceProofCodeHash(raceGrant.code)},now+392);
    const raceInput={...credentials(raceGrant.code),nonce:raceProof.nonce,
      signature:sign("sha256",deviceProofMessage(raceProof),key.privateKey).toString("base64url")};
    const races=await Promise.allSettled(Array.from({length:12},()=>
      issueAtomicProofBoundLabSession(raceInput,first,now+393)));
    assert.equal(races.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(races.filter(x=>x.status==="rejected").length,11);




    // Revocation invalidates both already issued grants and future issuance.
    const pendingSecond=await issueMobileAuthorizationCode(codeStore,request,config,second,now+400);
    const existingSecond=await issueMobileAuthorizationCode(codeStore,request,config,second,now+401);
    const secondSession=await issueSessionAfterCodeRedemption(
      codeStore,sessionStore,credentials(existingSecond.code),second,now+402
    );
    await revokeRegisteredMobileDeviceHash(secondHash,now+500);
    await assert.rejects(verifyAndConsumeDeviceProof(proofs,secondProof.nonce,secondSignature,
      secondScope,secondApproval,now+501));
    await assert.rejects(loadApprovedMobileKey({...secondKeyScope,issuedAtMs:now+501}));
    await assert.rejects(issueAtomicProofBoundLabSession({...credentials(revocable.code),
      nonce:secondProof.nonce,signature:secondSignature},second,now+502));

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
    await sleep(180);
    assert.equal(done,false,"issue must wait while physical MySQL device row is locked");
    await locker.commit();
    transactionOpen=false;
    assert.equal(await waiting,"denied","issued grants must be refused after revoked lock commits");
    await revokeRegisteredMobileDeviceHash(firstHash,now+802);
    await assert.rejects(verifyMobileSession(sessionStore,native.handle,first,now+803));
    await assert.rejects(verifyMobileSession(sessionStore,result.handle,first,now+803));
    await assert.rejects(verifyMobileSession(sessionStore,generatedSession.handle,first,now+803));
    const [firstSessions]=await observer.execute<RowDataPacket[]>(
      "SELECT revoked_at_ms FROM mobile_sessions WHERE device_hash=?",[firstHash]
    );
    assert.equal(Number(firstSessions[0]?.revoked_at_ms),now+800);

    // A known, revoked device remains blocked even after attempted re-enroll.
    await assert.rejects(registerApprovedMobileDevice({
      deviceHash:firstHash,userId:31,organizationId:44,teamId:55,
      registeredAtMs:now+900,revokedAtMs:null
    }));
    process.stdout.write("PASS: MySQL 8.4 migration 0025; PKCE single-use; multi-connection lock; session and device revocation.\\n");
  } finally {
    if(transactionOpen)await locker.rollback().catch(()=>{});
    // All mutation is confined to the per-run throwaway CI database.
    await observer.execute("DROP TABLE IF EXISTS mobile_gps_receipts").catch(()=>{});
    await observer.execute("DROP TABLE IF EXISTS mobile_device_proof_challenges").catch(()=>{});
    await observer.execute("DROP TABLE IF EXISTS mobile_device_keys").catch(()=>{});
    for(const hash of hashes){
      await observer.execute("DELETE FROM mobile_sessions WHERE device_hash=?",[hash]).catch(()=>{});
      await observer.execute("DELETE FROM mobile_authorization_codes WHERE device_hash=?",[hash]).catch(()=>{});
      await observer.execute("DELETE FROM mobile_registered_devices WHERE device_hash=?",[hash]).catch(()=>{});
    }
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
    process.stderr.write("Mobile auth CI MySQL smoke failed: "+
      (error instanceof Error?error.name:"UnknownError")+"\\n",()=>process.exit(1));
  },
);
