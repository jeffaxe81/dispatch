// #253: isolated real browser / TLS / rootRouter / MySQL scope evidence.
// Only this file and its dedicated workflow are introduced; production unchanged.
import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import { users, teams, organizations, accessRoles, accessPermissions, rolePermissions,
  auditLogs } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { hashLocalPassword, verifyLocalSessionToken } from "./localAuth";
import { hashLocalSessionId, registerLocalAuthSession } from "./localAuthSessions";
import { assignUserRole, assignTeamToIncident, setDbForTesting } from "./dbLegacy";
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

describe.skipIf(!enabled)("F05 #253 real HTTPS tenant selection and session scope",()=>{
  afterAll(()=>setDbForTesting(null));
  it("enforces multi-tenant selection, live team transfer/revocation and session expiry in the actual PWA",async()=>{
    const dbClient=await createConnection(settings());
    const db=drizzle({client:dbClient});
    let child:ChildProcess|undefined,browser:any;
    let stage="database";
    const statuses:string[]=[];
    try{
      await dbClient.query("SET SESSION time_zone = '+00:00'");
      const [version]=await dbClient.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version");
      expect(version[0].db).toBe("dispatch_r004_homologation");
      expect(String(version[0].version)).toMatch(/^8\.4\./);
      const [tables]=await dbClient.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()");
      expect(Number(tables[0].n)).toBe(0);
      await migrate(db,{migrationsFolder:"drizzle"});setDbForTesting(db);
      const suffix=randomUUID().replaceAll("-","").slice(0,20);
      const username="tenant-pwa-"+suffix,password="R004-only-"+randomBytes(18).toString("hex");
      const passwordHash=await hashLocalPassword(password);
      const [orgA]=await db.insert(organizations).values({code:"ta-"+suffix,name:"Synthetic company A"}).$returningId();
      const [orgB]=await db.insert(organizations).values({code:"tb-"+suffix,name:"Synthetic company B"}).$returningId();
      const [teamA]=await db.insert(teams).values({code:"ta-"+suffix,name:"Synthetic team A",agency:"Test only",organizationId:orgA.id}).$returningId();
      const [teamB]=await db.insert(teams).values({code:"tb-"+suffix,name:"Synthetic team B",agency:"Test only",organizationId:orgB.id}).$returningId();
      const [agent]=await db.insert(users).values({openId:username,username,passwordHash,operationalRole:"agente",teamId:teamA.id}).$returningId();
      const adminName="tenant-admin-"+suffix,adminPassword="R004-admin-"+randomBytes(18).toString("hex");
      const adminHash=await hashLocalPassword(adminPassword);
      const [admin]=await db.insert(users).values({openId:adminName,username:adminName,passwordHash:adminHash,role:"admin",operationalRole:"administrador"}).$returningId();
      const [globalRole]=await db.insert(accessRoles).values({code:"tenant-"+suffix,name:"Synthetic multi-company read/transition role",defaultScope:"global"}).$returningId();
      const [existingAgentRole]=await db.select().from(accessRoles).where(eq(accessRoles.code,"agente_campo")).limit(1);
      const teamRole=existingAgentRole??(await db.insert(accessRoles).values({code:"agente_campo",name:"Agent field fixture",defaultScope:"equipe"}).$returningId())[0];
      for(const code of ["occurrences.view","occurrences.transition"]){
        const [existing]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
        const permission=existing??(await db.insert(accessPermissions).values({code,resource:"occurrences",action:code.split(".")[1]}).$returningId())[0];
        // Existing seeded permissions are left intact; insert only missing links.
        for(const roleId of [globalRole.id,teamRole.id]){
          const links=await db.select().from(rolePermissions).where(eq(rolePermissions.roleId,roleId));
          if(!links.some(link=>link.permissionId===permission.id))await db.insert(rolePermissions).values({roleId,permissionId:permission.id});
        }
      }
      // A global read/transition grant exposes multiple company choices but
      // does NOT override the agent's own team at the incidents.list boundary.
      await assignUserRole({userId:agent.id,actorUserId:admin.id,roleId:globalRole.id});
      const session={userId:admin.id,jti:randomBytes(32).toString("hex"),expiresAt:new Date(Math.floor(Date.now()/1000)*1000+3600000)};
      await registerLocalAuthSession(session,adminHash);
      const makeIncident=async(orgId:number,teamId:number,label:string)=>{
        const incident=await createIncidentForTenant(orgId,{actorUserId:admin.id,session,category:"Synthetic scope "+label,
          priority:"media",origin:"central",description:"Synthetic scope "+label,address:"Synthetic address",latitude:0,longitude:0});
        await assignTeamToIncident({incidentId:incident.id,teamId,actorUserId:admin.id,session});
        return incident;
      };
      const incidentA=await makeIncident(orgA.id,teamA.id,"A");
      const incidentB=await makeIncident(orgB.id,teamB.id,"B");
      stage="trusted TLS";
      const probe=startProbe();child=probe.child;
      const origin="https://127.0.0.1:"+await probe.ready;
      const {request}=await import("node:https");
      await expect(new Promise<void>((resolve,reject)=>{
        const req=request(origin+"/api/trpc/auth.me",{ca:[],rejectUnauthorized:true},res=>{res.resume();resolve();});
        req.on("error",reject);req.setTimeout(5000,()=>req.destroy(new Error("TLS timeout")));req.end();
      })).rejects.toThrow(/certificate|self.signed|issuer/i);
      const {chromium}=await import(process.env.AXE_FIELD_BROWSER!);
      browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
      const context=await browser.newContext({serviceWorkers:"block",viewport:{width:412,height:915},ignoreHTTPSErrors:false});
      await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
      const page=await context.newPage();page.setDefaultTimeout(12000);
      const pathOf=(url:string)=>new URL(url).pathname.split("/").at(-1);
      const network:{path:string;status:number}[]=[];
      page.on("response",(r:any)=>{if(r.url().startsWith(origin+"/api/trpc/")){
        const path=pathOf(r.url())!;network.push({path,status:r.status()});statuses.push(path+":"+r.status());
      }});
      const button=(name:string)=>page.getByRole("button",{name,exact:true});
      const select=page.locator("#organization");
      const cards=page.locator("button.incident-card");
      const own=(code:string)=>cards.filter({hasText:code});
      const login=async()=>{
        await page.locator('input[autocomplete="username"]').fill(username);
        await page.locator('input[autocomplete="current-password"]').fill(password);
        const offset=network.length;
        await button("Entrar").click();
        await select.waitFor();
        const chain=network.slice(offset).filter(x=>["auth.login","auth.me","tenant.selection","access.me"].includes(x.path));
        expect(chain.map(x=>x.path)).toEqual(["auth.login","auth.me","tenant.selection","access.me"]);
        expect(chain.every(x=>x.status===200)).toBe(true);
        const c=(await context.cookies(origin)).find((cookie:any)=>cookie.name===COOKIE_NAME);
        expect(Boolean(c?.secure&&c?.httpOnly&&c?.sameSite==="Lax")).toBe(true);
        expect(await page.evaluate((name:string)=>!document.cookie.split(";").some(c=>c.trim().startsWith(name+"=")),COOKIE_NAME)).toBe(true);
        return c;
      };
      const req=(procedure:string,input:unknown,tenant?:number,cookie?:string)=>{
        const url=new URL(origin+"/api/trpc/"+procedure);
        url.searchParams.set("input",JSON.stringify(superjson.serialize(input)));
        const headers:Record<string,string>={accept:"application/json"};
        if(tenant!==undefined)headers["x-organization-id"]=String(tenant);
        if(cookie)headers.cookie=COOKIE_NAME+"="+cookie;
        return fetch(url,{headers,signal:AbortSignal.timeout(5000),redirect:"error"});
      };
      const mutation=async(procedure:string,input:unknown,cookie?:string)=>{
        const headers:Record<string,string>={accept:"application/json","content-type":"application/json",origin,"sec-fetch-site":"same-origin"};
        if(cookie)headers.cookie=COOKIE_NAME+"="+cookie;
        return fetch(origin+"/api/trpc/"+procedure,{method:"POST",headers,body:JSON.stringify(superjson.serialize(input)),signal:AbortSignal.timeout(10000),redirect:"error"});
      };
      const listInput={page:1,pageSize:50};
      const listPath=origin+"/api/trpc/incidents.list";
      const waitDenied=(status:number)=>page.waitForResponse((r:any)=>r.url().startsWith(listPath)&&r.status()===status,{timeout:12000});
      const waitLogin=async()=>{
        await page.getByRole("heading",{name:"Entrar na central",exact:true}).waitFor();
        expect(await cards.count()).toBe(0);
        expect(await page.getByLabel("Compartilhar localização enquanto o aplicativo estiver ativo").count()).toBe(0);
        expect(await button("Aceitar despacho").count()).toBe(0);
      };
      stage="multi-company selection";
      expect((await req("tenant.selection",null)).status).toBe(401);
      const documentResponse=await page.goto(origin+"/");
      expect(documentResponse.status()).toBe(200);expect(await documentResponse.securityDetails()).not.toBeNull();
      const cookie1=await login();
      const options=await select.locator("option").evaluateAll((nodes:any[])=>nodes.map(n=>n.value));
      expect(options).toContain(String(orgA.id));expect(options).toContain(String(orgB.id));
      expect(await select.inputValue()).toBe("");expect(await cards.count()).toBe(0);
      const selectionResponse=await req("tenant.selection",null,undefined,cookie1.value);
      expect(selectionResponse.status).toBe(200);
      const selection=superjson.deserialize<any>((await selectionResponse.json()).result.data);
      expect(selection.requiresSelection).toBe(true);expect(selection.activeOrganizationId).toBeNull();
      expect(selection.organizations.map((o:any)=>o.id)).toEqual(expect.arrayContaining([orgA.id,orgB.id]));
      expect((await req("incidents.list",listInput,undefined,cookie1.value)).status).toBe(400);
      await select.selectOption(String(orgA.id));await own(incidentA.code).waitFor();
      expect(await own(incidentB.code).count()).toBe(0);
      // A team filter supplied by the caller must never widen the agent's scope.
      const forged=await req("incidents.list",{...listInput,teamId:teamB.id},orgA.id,cookie1.value);
      expect(forged.status).toBe(200);
      const scoped=superjson.deserialize<any>((await forged.json()).result.data);
      expect(scoped.rows.map((r:any)=>r.incident.id)).toEqual([incidentA.id]);
      stage="403 on selected company with wrong team";
      const deniedB=waitDenied(403);
      await select.selectOption(String(orgB.id));await deniedB;await waitLogin();
      expect(await own(incidentA.code).count()).toBe(0);expect(await own(incidentB.code).count()).toBe(0);
      console.log("AXD_253_MULTI_TENANT_TEAM_DENIAL_PASS");
      stage="login before concurrent team transfer";
      const cookie2=await login();await select.selectOption(String(orgA.id));await own(incidentA.code).waitFor();
      const current=await verifyLocalSessionToken(cookie2.value);expect(current?.userId).toBe(agent.id);
      const adminLogin=await mutation("auth.login",{username:adminName,password:adminPassword});
      expect(adminLogin.status).toBe(200);
      const adminCookie=adminLogin.headers.get("set-cookie")?.split(";")[0];
      if(!adminCookie?.startsWith(COOKIE_NAME+"="))throw new Error("Admin fixture cookie absent");
      const adminToken=adminCookie.slice(COOKIE_NAME.length+1);
      // Hold the filtered GETs until the already-authorized first page really
      // returns HTTP 200; then use the real administration mutation to change
      // the team and revoke its old session. Deliver the original first page
      // and allow the sibling requests through to the real rootRouter.
      stage="team transfer during grouped read";
      let release!:()=>void;
      const gate=new Promise<void>(resolve=>{release=resolve;});
      let mainStatus:number|undefined,adminStatus:number|undefined,handlerError=false;
      await page.route(listPath+"*",async(route:any)=>{
        const input=superjson.deserialize<any>(JSON.parse(new URL(route.request().url()).searchParams.get("input")!));
        if(input.status!==undefined){await gate;await route.continue().catch(()=>{});return;}
        try{
          const upstream=await route.fetch({maxRetries:0,maxRedirects:0});
          mainStatus=upstream.status();
          const transfer=await mutation("administration.updateUser",{userId:agent.id,operationalRole:"agente",teamId:teamB.id},adminToken);
          adminStatus=transfer.status;
          await route.fulfill({response:upstream});
          await upstream.dispose();
        }catch{handlerError=true;await route.abort().catch(()=>{});}
        finally{release();}
      });
      try{
        const denied=waitDenied(401);
        await button("Atualizar").click();
        await denied;await waitLogin();
        expect(mainStatus).toBe(200);expect(adminStatus).toBe(200);expect(handlerError).toBe(false);
      }finally{release();await page.unroute(listPath+"*");}
      const [userNow]=await db.select().from(users).where(eq(users.id,agent.id));
      expect(userNow.teamId).toBe(teamB.id);
      const [sessionNow]=await db.select().from(localAuthSessions).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(current!.jti)));
      expect(sessionNow.revokedAt).toBeInstanceOf(Date);
      expect((await req("tenant.selection",null,undefined,cookie2.value)).status).toBe(401);
      expect((await req("incidents.list",listInput,orgA.id,cookie2.value)).status).toBe(401);
      console.log("AXD_253_REVOKE_DURING_READ_PASS");
      stage="new team after reauthentication";
      const cookie3=await login();
      expect(await select.inputValue()).toBe(String(orgB.id));await own(incidentB.code).waitFor();
      expect(await own(incidentA.code).count()).toBe(0);
      expect(await select.locator("option").evaluateAll((nodes:any[])=>nodes.map(n=>n.value))).not.toContain(String(orgA.id));
      expect((await req("incidents.list",listInput,orgA.id,cookie3.value)).status).toBe(403);
      expect((await req("tenant.selection",null,0,cookie3.value)).status).toBe(400);
      const authorized=await req("incidents.list",listInput,orgB.id,cookie3.value);
      expect(authorized.status).toBe(200);
      const newScope=superjson.deserialize<any>((await authorized.json()).result.data);
      expect(newScope.rows.map((r:any)=>r.incident.id)).toEqual([incidentB.id]);
      console.log("AXD_253_NEW_SCOPE_ISOLATION_PASS");
      stage="persistent expiry while PWA active";
      const identity=await verifyLocalSessionToken(cookie3.value);expect(identity?.userId).toBe(agent.id);
      // Only the isolated registry row is aged; no production TTL or browser
      // clock is changed. The previously legitimate signed cookie is rejected.
      await db.update(localAuthSessions).set({expiresAt:new Date(Date.now()-60000)})
        .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity!.jti)));
      const expired=waitDenied(401);await button("Atualizar").click();await expired;await waitLogin();
      expect((await req("tenant.selection",null,undefined,cookie3.value)).status).toBe(401);
      const me=await req("auth.me",null,undefined,cookie3.value);
      expect(me.status).toBe(200);expect(superjson.deserialize((await me.json()).result.data)).toBeNull();
      const transfers=await db.select().from(auditLogs).where(eq(auditLogs.action,"operational_profile_updated"));
      expect(transfers.filter(x=>x.resourceId===agent.id&&x.actorUserId===admin.id)).toHaveLength(1);
      await context.close();
      console.log("AXD_253_EXPIRY_UI_FAIL_CLOSED_PASS");
      console.log("AXD_253_TENANT_HTTPS_PASS");
    }catch{
      throw new Error("AXD_253_TENANT_HTTPS_FAIL stage="+stage+" HTTP="+statuses.slice(-16).join(","));
    }finally{
      await browser?.close();if(child)await stopProbe(child);setDbForTesting(null);await dbClient.end();
    }
  },120000);
});
