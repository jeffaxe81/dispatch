// #253: isolated real browser, TLS, rootRouter and MySQL 8.4.
// Production code is not modified by this homologation fixture.
import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { and, eq } from "drizzle-orm";
import superjson from "superjson";
import { users, teams, organizations, accessRoles, accessPermissions, rolePermissions, auditLogs } from "../drizzle/schema";
import { hashLocalPassword } from "./localAuth";
import { registerLocalAuthSession } from "./localAuthSessions";
import { assignTeamToIncident, updateOperationalUser, setDbForTesting } from "./dbLegacy";
import { createIncidentForTenant } from "./tenantOperational";
import { COOKIE_NAME } from "../shared/const";

const enabled=process.env.AXE_TENANT_PWA_HTTPS==="1";
function settings(){
  const u=new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL??"");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||process.env.AXE_RUNTIME_ENV!=="homologation"||
    process.env.AXE_R004_MYSQL_TESTS!=="true"||!enabled||
    u.protocol!=="mysql:"||u.hostname!=="127.0.0.1"||u.pathname!=="/dispatch_r004_homologation"||
    u.username!=="r004_test"||!u.password||u.search||u.hash||!process.env.AXE_V8_TLS_DIR||
    !process.env.AXE_V8_BROWSER_DIST||!process.env.AXE_FIELD_BROWSER||!process.env.AXE_FIELD_CHROME||
    !process.env.NODE_EXTRA_CA_CERTS)throw new Error("Dedicated HTTPS tenant lab required");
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

type HttpOptions={cookie?:string;tenant?:number;input?:unknown;mutation?:boolean};
async function rpc(origin:string,procedure:string,options:HttpOptions={}){
  const url=new URL(origin+"/api/trpc/"+procedure);
  const headers:Record<string,string>={accept:"application/json"};
  if(options.cookie)headers.cookie=options.cookie;
  if(options.tenant!==undefined)headers["x-organization-id"]=String(options.tenant);
  const encoded=JSON.stringify(superjson.serialize(options.input??null));
  if(options.mutation){headers["content-type"]="application/json";headers.origin=origin;headers["sec-fetch-site"]="same-origin";}
  else url.searchParams.set("input",encoded);
  const response=await fetch(url,{method:options.mutation?"POST":"GET",headers,
    ...(options.mutation?{body:encoded}:{}),redirect:"error",signal:AbortSignal.timeout(7000)});
  const body=await response.json() as {result?:{data?:ReturnType<typeof superjson.serialize>}};
  return {status:response.status,data:body.result?.data===undefined?undefined:superjson.deserialize(body.result.data),
    cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
function latch(){let release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;});return {wait,release};}
const identity=(userId:number)=>({userId,jti:randomBytes(32).toString("hex"),expiresAt:new Date(Math.floor(Date.now()/1000)*1000+3600000)});
describe.skipIf(!enabled)("#253 official PWA HTTPS tenant revocation",()=>{
  afterAll(()=>setDbForTesting(null));
  it("fails closed during in-flight reads, changes team and tenant only after fresh login, rejects old and cross-tenant sessions",async()=>{
    const dbClient=await createConnection(settings());
    const db=drizzle({client:dbClient});
    let child:ChildProcess|undefined,browser:any;
    const releaseOld=latch(),releaseOthers=latch();
    let stage="database";
    const statuses:string[]=[];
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
      const username="tenant-agent-"+suffix,password="Tenant-only-"+randomBytes(20).toString("hex");
      const adminName="tenant-admin-"+suffix,adminPassword="Admin-only-"+randomBytes(20).toString("hex");
      const passwordHash=await hashLocalPassword(password),adminHash=await hashLocalPassword(adminPassword);
      const [orgA]=await db.insert(organizations).values({code:"a-"+suffix,name:"Synthetic tenant A"}).$returningId();
      const [orgB]=await db.insert(organizations).values({code:"b-"+suffix,name:"Synthetic tenant B"}).$returningId();
      const [teamA]=await db.insert(teams).values({code:"a-"+suffix,name:"Synthetic team A",agency:"Test only",organizationId:orgA.id}).$returningId();
      const [teamB]=await db.insert(teams).values({code:"b-"+suffix,name:"Synthetic team B",agency:"Test only",organizationId:orgB.id}).$returningId();
      const [admin]=await db.insert(users).values({openId:adminName,username:adminName,passwordHash:adminHash,role:"admin",operationalRole:"administrador"}).$returningId();
      const [agent]=await db.insert(users).values({openId:username,username,passwordHash,operationalRole:"agente",teamId:teamA.id}).$returningId();
      const adminSession=identity(admin.id);
      await registerLocalAuthSession(adminSession,adminHash);
      const adminAuth={expectedActor:{role:"admin",operationalRole:"administrador",teamId:null} as const,session:adminSession};
      // Prepare only the standard agent profile in this disposable schema.
      let [role]=await db.select().from(accessRoles).where(eq(accessRoles.code,"agente_campo")).limit(1);
      if(!role){
        const [{id}]=await db.insert(accessRoles).values({code:"agente_campo",name:"Synthetic field agent",defaultScope:"equipe"}).$returningId();
        [role]=await db.select().from(accessRoles).where(eq(accessRoles.id,id)).limit(1);
      }
      expect(role.defaultScope).toBe("equipe");
      for(const code of ["occurrences.view","occurrences.transition"]){
        const [previous]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
        const permission=previous??(await db.insert(accessPermissions).values({code,resource:"occurrences",action:code.split(".")[1]}).$returningId())[0];
        const [grant]=await db.select().from(rolePermissions).where(and(eq(rolePermissions.roleId,role.id),eq(rolePermissions.permissionId,permission.id))).limit(1);
        if(!grant)await db.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
      }
      await updateOperationalUser({userId:agent.id,operationalRole:"agente",teamId:teamA.id,actorUserId:admin.id},adminAuth);
      const make=async(orgId:number,teamId:number,label:string)=>{
        const incident=await createIncidentForTenant(orgId,{actorUserId:admin.id,session:adminSession,category:label,
          priority:"media",origin:"central",description:"Synthetic tenant boundary",address:"Synthetic address",latitude:0,longitude:0});
        await assignTeamToIncident({incidentId:incident.id,teamId,actorUserId:admin.id,session:adminSession});
        return incident;
      };
      const incidentA=await make(orgA.id,teamA.id,"Synthetic scope A only");
      const incidentB=await make(orgB.id,teamB.id,"Synthetic scope B only");
      stage="TLS";
      const probe=startProbe();child=probe.child;
      const origin="https://127.0.0.1:"+await probe.ready;
      const {request}=await import("node:https");
      const untrusted=new Promise<void>((resolve,reject)=>{
        const req=request(origin+"/api/trpc/auth.me",{ca:[],rejectUnauthorized:true},res=>{res.resume();resolve();});
        req.on("error",reject);req.setTimeout(5000,()=>req.destroy(new Error("TLS timeout")));req.end();
      });
      await expect(untrusted).rejects.toThrow(/certificate|self.signed|issuer/i);
      stage="multiple organization selection";
      const adminLogin=await rpc(origin,"auth.login",{mutation:true,input:{username:adminName,password:adminPassword}});
      expect(adminLogin.status).toBe(200);expect(adminLogin.cookie?.startsWith(COOKIE_NAME+"=")).toBe(true);
      const adminCookie=adminLogin.cookie!;
      const multiple=await rpc(origin,"tenant.selection",{cookie:adminCookie});
      expect(multiple.status).toBe(200);
      expect(multiple.data).toMatchObject({activeOrganizationId:null,requiresSelection:true,
        organizations:expect.arrayContaining([{id:orgA.id,code:"a-"+suffix,name:"Synthetic tenant A"},{id:orgB.id,code:"b-"+suffix,name:"Synthetic tenant B"}])});
      for(const tenant of [orgA.id,orgB.id]){
        const selected=await rpc(origin,"tenant.selection",{cookie:adminCookie,tenant});
        expect(selected.status).toBe(200);expect(selected.data).toMatchObject({activeOrganizationId:tenant,requiresSelection:false});
      }
      const {chromium}=await import(process.env.AXE_FIELD_BROWSER!);
      browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
      const context=await browser.newContext({serviceWorkers:"block",viewport:{width:412,height:915},ignoreHTTPSErrors:false});
      await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
      const page=await context.newPage();page.setDefaultTimeout(12000);
      page.on("response",(res:any)=>{const u=new URL(res.url());if(u.origin===origin&&u.pathname.startsWith("/api/trpc/"))statuses.push(u.pathname.split("/").pop()+":"+res.status());});
      const button=(name:string)=>page.getByRole("button",{name,exact:true});
      const organization=page.locator("#organization");
      const card=(code:string)=>page.locator("button.incident-card").filter({hasText:code});
      const login=async()=>{
        await page.locator('input[autocomplete="username"]').fill(username);
        await page.locator('input[autocomplete="current-password"]').fill(password);
        await button("Entrar").click();await organization.waitFor();
      };
      const list={page:1,pageSize:100};
      const listIds=(data:any)=>data.rows.map((row:any)=>row.incident.id);
      stage="agent A login and foreign tenant denial";
      const doc=await page.goto(origin+"/");expect(doc.status()).toBe(200);expect(await doc.securityDetails()).not.toBeNull();
      expect(await page.evaluate(()=>window.isSecureContext&&location.protocol==="https:")).toBe(true);
      await login();expect(await organization.inputValue()).toBe(String(orgA.id));
      await card(incidentA.code).waitFor();expect(await card(incidentB.code).count()).toBe(0);
      await expect.poll(()=>button("Aceitar despacho").isEnabled()).toBe(true);
      const initialCookie=(await context.cookies(origin)).find((c:any)=>c.name===COOKIE_NAME);
      expect(initialCookie).toMatchObject({secure:true,httpOnly:true,sameSite:"Lax"});
      const oldCookie=COOKIE_NAME+"="+initialCookie!.value;
      const authorized=await rpc(origin,"incidents.list",{cookie:oldCookie,tenant:orgA.id,input:list});
      expect(authorized.status).toBe(200);expect(listIds(authorized.data)).toEqual([incidentA.id]);
      expect((await rpc(origin,"incidents.list",{cookie:oldCookie,tenant:orgB.id,input:list})).status).toBe(403);
      expect((await rpc(origin,"tenant.selection",{cookie:oldCookie})).data).toMatchObject({organizations:[{id:orgA.id}],activeOrganizationId:orgA.id,requiresSelection:false});
      stage="in-flight real response hold";
      let holding=false,oldSuccess:number|undefined,oldData:any,heldOthers=0,lateRelease=false,interceptionError=false;
      const oldReady=latch();
      let mutationCount=0;
      page.on("request",(r:any)=>{if(r.method()==="POST"&&/\/api\/trpc\/(incidents\.|teams\.recordLocation)/.test(new URL(r.url()).pathname))mutationCount++;});
      const pattern="**/api/trpc/incidents.list*";
      await page.route(pattern,async(route:any)=>{
        if(!holding){await route.continue().catch(()=>{});return;}
        try {
          const url=new URL(route.request().url());
          const input=superjson.deserialize<{status?:string}>(JSON.parse(url.searchParams.get("input")!));
          if(!input.status&&oldSuccess===undefined){
            const response=await route.fetch({timeout:10000});
            oldSuccess=response.status();
            const body=await response.json();oldData=superjson.deserialize(body.result.data);
            oldReady.release();
            // The response is real and already computed over TLS. Preserve
            // its body unchanged; only delivery to the browser is delayed.
            await releaseOld.wait;lateRelease=true;
            await route.fulfill({response}).catch(()=>{}); // group abort is safe
          }else {
            heldOthers++;await releaseOthers.wait;
            await route.continue().catch(()=>{});
          }
        }catch{interceptionError=true;oldReady.release();await route.abort().catch(()=>{});}
      });
      holding=true;
      await button("Atualizar").click();
      await Promise.race([oldReady.wait,new Promise<void>((_,reject)=>setTimeout(()=>reject(new Error("No real response")),10000))]);
      expect(oldSuccess).toBe(200);expect(listIds(oldData)).toEqual([incidentA.id]);
      await expect.poll(()=>heldOthers,{timeout:5000}).toBeGreaterThanOrEqual(1);
      expect(await button("Aceitar despacho").isDisabled()).toBe(true);
      stage="live team reassignment and server revocation";
      await updateOperationalUser({userId:agent.id,operationalRole:"agente",teamId:teamB.id,actorUserId:admin.id},adminAuth);
      const [moved]=await db.select().from(users).where(eq(users.id,agent.id));
      expect(moved.teamId).toBe(teamB.id);
      for(const procedure of ["tenant.selection","access.me","incidents.list"]){
        expect((await rpc(origin,procedure,{cookie:oldCookie,tenant:orgA.id,input:procedure==="incidents.list"?list:undefined})).status).toBe(401);
      }
      expect((await rpc(origin,"auth.me",{cookie:oldCookie})).data).toBeNull();
      releaseOthers.release();
      await page.getByRole("heading",{name:"Entrar na central",exact:true}).waitFor();
      expect(statuses.some(s=>s==="incidents.list:401")).toBe(true);
      expect(await card(incidentA.code).count()).toBe(0);
      expect(await organization.count()).toBe(0);
      releaseOld.release();
      await expect.poll(()=>lateRelease).toBe(true);
      await page.unroute(pattern);holding=false;
      expect(interceptionError).toBe(false);
      expect(await card(incidentA.code).count()).toBe(0);
      expect(await button("Aceitar despacho").count()).toBe(0);
      expect(mutationCount).toBe(0);
      stage="fresh login B and old tenant isolation";
      await login();expect(await organization.inputValue()).toBe(String(orgB.id));
      await card(incidentB.code).waitFor();expect(await card(incidentA.code).count()).toBe(0);
      await expect.poll(()=>button("Aceitar despacho").isEnabled()).toBe(true);
      const newCookie=(await context.cookies(origin)).find((c:any)=>c.name===COOKIE_NAME);
      expect(newCookie).toMatchObject({secure:true,httpOnly:true,sameSite:"Lax"});
      const fresh=COOKIE_NAME+"="+newCookie!.value;
      expect(fresh).not.toBe(oldCookie);
      expect((await rpc(origin,"incidents.list",{cookie:fresh,tenant:orgA.id,input:list})).status).toBe(403);
      const b=await rpc(origin,"incidents.list",{cookie:fresh,tenant:orgB.id,input:list});
      expect(b.status).toBe(200);expect(listIds(b.data)).toEqual([incidentB.id]);
      expect((await rpc(origin,"incidents.list",{cookie:oldCookie,tenant:orgB.id,input:list})).status).toBe(401);
      expect(mutationCount).toBe(0);
      const audit=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"user"),eq(auditLogs.resourceId,agent.id),eq(auditLogs.action,"operational_profile_updated")));
      expect(audit.length).toBeGreaterThanOrEqual(2);
      await button("Sair").click();
      await page.getByRole("heading",{name:"Entrar na central",exact:true}).waitFor();
      expect((await rpc(origin,"tenant.selection",{cookie:fresh})).status).toBe(401);
      await context.close();
      console.log("AXD_PWA_TENANT_REVOCATION_HTTPS_PASS");
    }catch{
      throw new Error("AXD_PWA_TENANT_REVOCATION_HTTPS_FAIL stage="+stage+" HTTP="+statuses.slice(-24).join(","));
    }finally{
      releaseOthers.release();releaseOld.release();
      await browser?.close();
      if(child)await stopProbe(child);
      setDbForTesting(null);await dbClient.end();
    }
  },120000);
});
