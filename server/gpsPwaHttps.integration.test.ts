// #266: isolated real browser / TLS / rootRouter / MySQL evidence.
// Only this file and its dedicated workflow are introduced; production unchanged.
import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { and, eq } from "drizzle-orm";
import superjson from "superjson";
import { users, teams, organizations, accessRoles, accessPermissions, rolePermissions,
  teamLocations, auditLogs } from "../drizzle/schema";
import { teamLocationSequenceReceipts } from "../drizzle/localAuthSessionsSchema";
import { hashLocalPassword } from "./localAuth";
import { registerLocalAuthSession } from "./localAuthSessions";
import { assignUserRole, assignTeamToIncident, setDbForTesting } from "./dbLegacy";
import { createIncidentForTenant } from "./tenantOperational";
import { gpsCapturePayloadHash } from "./teamLocationCapture";
import { COOKIE_NAME } from "../shared/const";

const enabled=process.env.AXE_GPS_PWA_HTTPS==="1";
function settings(){
  const u=new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL??"");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||process.env.AXE_RUNTIME_ENV!=="homologation"||
    process.env.AXE_R004_MYSQL_TESTS!=="true"||!enabled||
    u.protocol!=="mysql:"||u.hostname!=="127.0.0.1"||u.pathname!=="/dispatch_r004_homologation"||
    u.username!=="r004_test"||!u.password||u.search||u.hash||!process.env.AXE_V8_TLS_DIR||
    !process.env.AXE_V8_BROWSER_DIST||!process.env.AXE_FIELD_BROWSER||!process.env.AXE_FIELD_CHROME||
    !process.env.NODE_EXTRA_CA_CERTS)throw new Error("Dedicated HTTPS GPS lab required");
  return {host:u.hostname,port:Number(u.port||3306),user:u.username,password:decodeURIComponent(u.password),
    database:"dispatch_r004_homologation",timezone:"Z",connectTimeout:10000,multipleStatements:false};
}
function startProbe(){
  const child=fork(fileURLToPath(new URL("./test/r004HttpProbe.ts",import.meta.url)),[],{
    execArgv:["--import","tsx"],stdio:["ignore","ignore","inherit","ipc"],
    env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:"test",AXE_RUNTIME_ENV:"homologation",
      AXE_R004_MYSQL_TESTS:"true",AXE_R004_MYSQL_TEST_DATABASE_URL:process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
      DATABASE_URL:process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,JWT_SECRET:process.env.JWT_SECRET,
      AXE_V8_TLS_DIR:process.env.AXE_V8_TLS_DIR,AXE_V8_BROWSER_DIST:process.env.AXE_V8_BROWSER_DIST}
  });
  const ready=new Promise<number>((resolve,reject)=>{
    const finish=(err?:Error,port?:number)=>{
      clearTimeout(timer);child.off("message",message);child.off("exit",fail);child.off("error",fail);
      if(err)reject(err);else resolve(port!);
    };
    const fail=()=>finish(new Error("HTTPS probe did not start"));
    const message=(m:any)=>{
      if(m?.type==="ready"&&m.pid===child.pid&&Number.isInteger(m.port)&&m.port>0&&m.port<65536)finish(undefined,m.port);
    };
    const timer=setTimeout(fail,15000);
    child.on("message",message);child.once("exit",fail);child.once("error",fail);
  });
  return {child,ready};
}
async function stopProbe(child:ChildProcess){
  if(child.exitCode!==null||child.signalCode!==null)return;
  await new Promise<void>(resolve=>{
    const timer=setTimeout(()=>child.kill("SIGKILL"),3000);
    child.once("exit",()=>{clearTimeout(timer);resolve();});
    child.kill("SIGTERM");
  });
}
type Fix={teamId:number;latitude:number;longitude:number;accuracyMeters:number;capturedAt:Date;
  captureId:string;sequence:number;deviceId:string};

describe.skipIf(!enabled)("F06 #266 GPS PWA HTTPS real",()=>{
  afterAll(()=>setDbForTesting(null));
  it("commits durable Mobile sequence, exact manual replay and next fix after reload over trusted HTTPS",async()=>{
    const dbClient=await createConnection(settings());
    const db=drizzle({client:dbClient});
    let child:ChildProcess|undefined,browser:any;
    let stage="database";
    const statuses:number[]=[];
    try{
      await dbClient.query("SET SESSION time_zone = '+00:00'");
      const [version]=await dbClient.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version");
      expect(version[0].db).toBe("dispatch_r004_homologation");
      expect(String(version[0].version)).toMatch(/^8\.4\./);
      const [tables]=await dbClient.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()");
      expect(Number(tables[0].n)).toBe(0);
      await migrate(db,{migrationsFolder:"drizzle"});
      setDbForTesting(db);
      const suffix=randomUUID().replaceAll("-","").slice(0,20);
      const username="gps-pwa-"+suffix,password="R004-only-"+randomBytes(18).toString("hex");
      const passwordHash=await hashLocalPassword(password);
      const [org]=await db.insert(organizations).values({code:"gps-"+suffix,name:"Synthetic GPS tenant"}).$returningId();
      const [team]=await db.insert(teams).values({code:"gps-"+suffix,name:"Synthetic GPS team",agency:"Test only",organizationId:org.id}).$returningId();
      const [agent]=await db.insert(users).values({openId:username,username,passwordHash,operationalRole:"agente",teamId:team.id}).$returningId();
      const [role]=await db.insert(accessRoles).values({code:"gps-"+suffix,name:"Synthetic GPS role",defaultScope:"equipe"}).$returningId();
      for(const code of ["occurrences.view","occurrences.transition"]){
        const [existing]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
        const permission=existing??(await db.insert(accessPermissions).values({code,resource:"occurrences",action:code.split(".")[1]}).$returningId())[0];
        await db.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
      }
      await assignUserRole({userId:agent.id,organizationId:org.id,teamId:team.id,actorUserId:agent.id,roleId:role.id});
      const session={userId:agent.id,jti:randomBytes(32).toString("hex"),expiresAt:new Date(Math.floor(Date.now()/1000)*1000+3600000)};
      await registerLocalAuthSession(session,passwordHash);
      const incident=await createIncidentForTenant(org.id,{actorUserId:agent.id,session,category:"Synthetic GPS field",
        priority:"media",origin:"central",description:"Synthetic GPS field",address:"Synthetic address",latitude:0,longitude:0});
      await assignTeamToIncident({incidentId:incident.id,teamId:team.id,actorUserId:agent.id,session});
      stage="TLS";
      const probe=startProbe();child=probe.child;
      const origin="https://127.0.0.1:"+await probe.ready;
      // Verify a client WITHOUT the temporary CA cannot reach the server.
      const {request}=await import("node:https");
      const untrusted=new Promise<void>((resolve,reject)=>{
        const req=request(origin+"/api/trpc/auth.me",{ca:[],rejectUnauthorized:true},res=>{res.resume();resolve();});
        req.on("error",reject);req.setTimeout(5000,()=>req.destroy(new Error("TLS timeout")));req.end();
      });
      await expect(untrusted).rejects.toThrow(/certificate|self.signed|issuer/i);
      const {chromium}=await import(process.env.AXE_FIELD_BROWSER!);
      browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
      const context=await browser.newContext({serviceWorkers:"block",viewport:{width:412,height:915},
        ignoreHTTPSErrors:false,geolocation:{latitude:0,longitude:0,accuracy:10}});
      await context.grantPermissions(["geolocation"],{origin});
      await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
      const page=await context.newPage();page.setDefaultTimeout(12000);
      page.on("response",(res:any)=>{if(res.url().startsWith(origin+"/api/trpc/"))statuses.push(res.status());});
      const button=(name:string)=>page.getByRole("button",{name,exact:true});
      const toggle=page.getByLabel("Compartilhar localização enquanto o aplicativo estiver ativo");
      const gpsUrl=origin+"/api/trpc/teams.recordLocation";
      const gpsPost=(r:any)=>r.url().split("?")[0]===gpsUrl&&r.method()==="POST";
      const readState=async()=>{
        const history=await db.select().from(teamLocations).where(eq(teamLocations.teamId,team.id)).orderBy(teamLocations.id);
        const receipts=await db.select().from(teamLocationSequenceReceipts).where(eq(teamLocationSequenceReceipts.teamId,team.id)).orderBy(teamLocationSequenceReceipts.sequence);
        const audits=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
          eq(auditLogs.resourceId,team.id),eq(auditLogs.action,"location_received"))).orderBy(auditLogs.id);
        const [position]=await db.select({at:teams.lastLocationAt,latitude:teams.lastLatitude,longitude:teams.lastLongitude}).from(teams).where(eq(teams.id,team.id));
        return {history,receipts,audits,position};
      };
      function verifyFix(state:Awaited<ReturnType<typeof readState>>,fix:Fix,n:number){
        expect(state.history).toHaveLength(n);expect(state.receipts).toHaveLength(n);expect(state.audits).toHaveLength(n);
        const hash=gpsCapturePayloadHash(fix);
        expect(state.history[n-1]).toMatchObject({captureId:fix.captureId,capturePayloadHash:hash,capturedAt:fix.capturedAt,captureScopeOrgId:org.id});
        expect(state.receipts[n-1]).toMatchObject({captureId:fix.captureId,payloadHash:hash,organizationId:org.id,teamId:team.id,sequence:fix.sequence});
        expect(state.receipts[n-1].deviceHash).toMatch(/^[0-9a-f]{64}$/);
        expect(state.receipts[n-1].deviceHash).not.toBe(fix.deviceId);
        expect(state.position.at).toEqual(fix.capturedAt);
        expect(Number(state.position.latitude)).toBe(fix.latitude);
        expect(Number(state.position.longitude)).toBe(fix.longitude);
      }
      stage="browser login";
      const documentResponse=await page.goto(origin+"/");
      expect(documentResponse.status()).toBe(200);
      expect(await documentResponse.securityDetails()).not.toBeNull();
      expect(await page.evaluate(()=>window.isSecureContext&&location.protocol==="https:")).toBe(true);
      await page.locator('input[autocomplete="username"]').fill(username);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await button("Entrar").click();
      const organization=page.locator("#organization");await organization.waitFor();
      if(await organization.inputValue()!==String(org.id))await organization.selectOption(String(org.id));
      const authCookie=(await context.cookies(origin)).find((c:any)=>c.name===COOKIE_NAME);
      expect(Boolean(authCookie?.secure&&authCookie?.httpOnly)).toBe(true);
      stage="assignment";
      await page.locator("button.incident-card").filter({hasText:incident.code}).click();
      const [accept]=await Promise.all([page.waitForResponse((r:any)=>r.url().split("?")[0]===origin+"/api/trpc/incidents.respondToAssignment"&&r.request().method()==="POST"),button("Aceitar despacho").click()]);
      expect(accept.status()).toBe(200);
      await toggle.waitFor();
      await expect.poll(()=>toggle.isEnabled(),{timeout:12000}).toBe(true);
      expect(await toggle.isChecked()).toBe(false);
      // Observe requests at the actual browser transport. A CDP response-stage
      // failure discards only an ACK AFTER it has crossed the TLS connection.
      const sent:Fix[]=[];
      page.on("request",(r:any)=>{if(gpsPost(r))sent.push(superjson.deserialize<Fix>(r.postDataJSON()));});
      const cdp=await context.newCDPSession(page);
      let dropStatus:number|undefined;
      let dropFailed=false;
      await cdp.send("Fetch.enable",{patterns:[{urlPattern:gpsUrl+"*",requestStage:"Response"}]});
      cdp.on("Fetch.requestPaused",async(event:any)=>{
        try{
          if(event.request.method==="POST"&&dropStatus===undefined){
            dropStatus=event.responseStatusCode;
            await cdp.send("Fetch.failRequest",{requestId:event.requestId,errorReason:"Failed"});
          }else await cdp.send("Fetch.continueRequest",{requestId:event.requestId});
        }catch{dropFailed=true;}
      });
      stage="committed ACK loss";
      await toggle.check();
      // Synthetic provider fixture only; all app and API code runs unmodified.
      await context.setGeolocation({latitude:0.001,longitude:0.001,accuracy:10});
      await page.getByText(/Há um envio GPS sem confirmação/).waitFor({timeout:12000});
      expect(dropStatus).toBe(200);expect(dropFailed).toBe(false);
      await cdp.send("Fetch.disable");
      expect(sent).toHaveLength(1);
      const original=sent[0];
      expect(original.teamId).toBe(team.id);expect(original.sequence).toBe(1);
      expect(original.captureId).toMatch(/^[a-f0-9-]{36}$/);expect(original.deviceId).toMatch(/^[a-f0-9-]{36}$/);
      expect(original.capturedAt).toBeInstanceOf(Date);
      const committed=await readState();verifyFix(committed,original,1);
      stage="manual same-payload replay";
      await expect.poll(()=>toggle.isEnabled(),{timeout:8000}).toBe(true);
      expect(await toggle.isChecked()).toBe(false);
      expect(sent).toHaveLength(1);
      await toggle.check();
      const retry=button("Confirmar nova tentativa");
      await expect.poll(()=>retry.isEnabled(),{timeout:6000}).toBe(true);
      expect(sent).toHaveLength(1);
      const [reply]=await Promise.all([page.waitForResponse((r:any)=>gpsPost(r.request())),retry.click()]);
      expect(reply.status()).toBe(200);
      expect(sent).toHaveLength(2);expect(sent[1]).toEqual(original);
      expect(await readState()).toEqual(committed);
      await page.getByText(/Posição transmitida às/).waitFor();
      stage="reload and advance durable sequence";
      await page.reload();
      await toggle.waitFor();
      await expect.poll(()=>toggle.isEnabled(),{timeout:12000}).toBe(true);
      expect(await toggle.isChecked()).toBe(false);
      expect(sent).toHaveLength(2);
      const nextReply=page.waitForResponse((r:any)=>gpsPost(r.request()));
      await toggle.check();
      await context.setGeolocation({latitude:0.002,longitude:0.002,accuracy:10});
      expect((await nextReply).status()).toBe(200);
      expect(sent).toHaveLength(3);
      const next=sent[2];
      expect(next.sequence).toBe(2);expect(next.deviceId).toBe(original.deviceId);
      expect(next.captureId).not.toBe(original.captureId);expect(next.capturedAt.getTime()).toBeGreaterThan(original.capturedAt.getTime());
      const final=await readState();verifyFix(final,next,2);
      expect(final.receipts[1].sessionHash).toBe(final.receipts[0].sessionHash);
      expect(final.receipts[1].deviceHash).toBe(final.receipts[0].deviceHash);
      await context.close();
      console.log("AXD_PWA_GPS_HTTPS_SEQUENCE_REPLAY_PASS");
    }catch{
      // No passwords, session cookies, UUIDs, coordinates or SQL payloads in logs.
      throw new Error("AXD_PWA_GPS_HTTPS_FAIL stage="+stage+" HTTP="+statuses.slice(-12).join(","));
    }finally{
      await browser?.close();
      if(child)await stopProbe(child);
      setDbForTesting(null);await dbClient.end();
    }
  },120000);
});
