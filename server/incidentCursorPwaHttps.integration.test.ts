// #265: isolated real browser / TLS / rootRouter / MySQL scope evidence.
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
  incidents } from "../drizzle/schema";
import { incidentTenantScopes } from "../drizzle/tenantScopeSchema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";
import { hashLocalPassword, verifyLocalSessionToken } from "./localAuth";
import { hashLocalSessionId } from "./localAuthSessions";
import { assignUserRole, setDbForTesting } from "./dbLegacy";
import { COOKIE_NAME } from "../shared/const";

const enabled=process.env.AXE_CURSOR_PWA_HTTPS==="1";
function settings(){
  const u=new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL??"");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||process.env.AXE_RUNTIME_ENV!=="homologation"||
    process.env.AXE_R004_MYSQL_TESTS!=="true"||!enabled||
    u.protocol!=="mysql:"||u.hostname!=="127.0.0.1"||u.pathname!=="/dispatch_r004_homologation"||
    u.username!=="r004_test"||!u.password||u.search||u.hash||!process.env.AXE_V8_TLS_DIR||
    !process.env.AXE_V8_BROWSER_DIST||!process.env.AXE_FIELD_BROWSER||!process.env.AXE_FIELD_CHROME||
    !process.env.NODE_EXTRA_CA_CERTS)throw new Error("Dedicated HTTPS cursor lab required");
  return {host:u.hostname,port:Number(u.port||3306),user:u.username,password:decodeURIComponent(u.password),
    database:"dispatch_r004_homologation",timezone:"Z",connectTimeout:10000,multipleStatements:false};
}
function startProbe(){
  const child=fork(fileURLToPath(new URL("./test/r004HttpProbe.ts",import.meta.url)),[],{
    execArgv:["--import","tsx"],stdio:["ignore","ignore","inherit","ipc"],
    env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:"test",AXE_RUNTIME_ENV:"homologation",
      DISPATCH_INCIDENT_SNAPSHOT_ENABLED:"1",AXE_R004_MYSQL_TESTS:"true",AXE_R004_MYSQL_TEST_DATABASE_URL:process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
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

describe.skipIf(!enabled)("#265 actual PWA cursor over trusted TLS, MySQL 8.4",()=>{
  afterAll(()=>setDbForTesting(null));
  it("freezes membership across insertion, rejects foreign cursor and revocation between pages",async()=>{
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
      await migrate(db,{migrationsFolder:"drizzle"});setDbForTesting(db);
      const suffix=randomUUID().replaceAll("-","").slice(0,16);
      const username="cursor-"+suffix,password="R004-only-"+randomBytes(18).toString("hex");
      const passwordHash=await hashLocalPassword(password);
      const [org]=await db.insert(organizations).values({code:"cursor-"+suffix,name:"Synthetic cursor tenant"}).$returningId();
      const [otherOrg]=await db.insert(organizations).values({code:"other-"+suffix,name:"Synthetic other tenant"}).$returningId();
      const [team]=await db.insert(teams).values({code:"cursor-"+suffix,name:"Synthetic cursor team",agency:"Test only",organizationId:org.id}).$returningId();
      const [otherTeam]=await db.insert(teams).values({code:"other-"+suffix,name:"Synthetic other team",agency:"Test only",organizationId:otherOrg.id}).$returningId();
      const [agent]=await db.insert(users).values({openId:username,username,passwordHash,operationalRole:"agente",teamId:team.id}).$returningId();
      const [role]=await db.insert(accessRoles).values({code:"cursor-"+suffix,name:"Synthetic field role",defaultScope:"equipe"}).$returningId();
      for(const code of ["occurrences.view","occurrences.transition"]){
        const [existing]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
        const permission=existing??(await db.insert(accessPermissions).values({code,resource:"occurrences",action:code.split(".")[1]}).$returningId())[0];
        await db.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
      }
      await assignUserRole({userId:agent.id,actorUserId:agent.id,organizationId:org.id,teamId:team.id,roleId:role.id});
      const seed=async(first:number,n:number,tenantId:number,teamId:number,when:Date,activeId?:number)=>{
        const codes=Array.from({length:n},(_,i)=>"CUR-"+String(first+i).padStart(5,"0")+"-"+suffix);
        await db.transaction(async tx=>{
          const ids=await tx.insert(incidents).values(codes.map((code,i)=>({
            code,status:(first+i===activeId?"aceita":"concluida") as "aceita"|"concluida",
            priority:"media" as const,category:"Synthetic cursor",description:"Synthetic cursor",address:"Synthetic",
            latitude:"0",longitude:"0",assignedTeamId:teamId,createdByUserId:agent.id,createdAt:when
          }))).$returningId();
          await tx.insert(incidentTenantScopes).values(ids.map(({id})=>({incidentId:id,organizationId:tenantId})));
        });
        return codes;
      };
      const initial=await seed(1,201,org.id,team.id,new Date("2026-01-01T00:00:00Z"),1);
      const foreign=await seed(9000,1,otherOrg.id,otherTeam.id,new Date("2026-01-02T00:00:00Z"));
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
      const path=origin+"/api/trpc/incidents.list";
      const cards=page.locator("button.incident-card");
      const button=(name:string)=>page.getByRole("button",{name,exact:true});
      const organization=page.locator("#organization");
      const parse=(url:string)=>superjson.deserialize<any>(JSON.parse(new URL(url).searchParams.get("input")!));
      const codeSet=async()=>new Set(await cards.evaluateAll((nodes:HTMLElement[])=>nodes.map(n=>n.getAttribute("aria-label")?.match(/^Abrir ocorrência (CUR-\d+-[a-f0-9]+),/)?.[1])));
      let inserted:string[]=[],firstCursor:string|undefined,firstPage:number[]=[];
      let intercepted=false,handlerError=false;
      const requestInputs:{snapshot:unknown;cursor:boolean;status:unknown}[]=[];
      page.on("request",(r:any)=>{if(r.url().startsWith(path)){
        const input=parse(r.url());requestInputs.push({snapshot:input.snapshot,cursor:input.cursor!==undefined,status:input.status});
      }});
      page.on("response",(r:any)=>{if(r.url().startsWith(path))statuses.push(r.status());});
      // Preserve the actual upstream response; insert fresh rows only after the
      // first query commits its membership, before the browser can request page 2.
      await page.route(path+"*",async(route:any)=>{
        const input=parse(route.request().url());
        if(intercepted||input.status!==undefined||input.cursor!==undefined){await route.continue().catch(()=>{});return;}
        intercepted=true;
        try{
          const upstream=await route.fetch({maxRetries:0,maxRedirects:0});
          expect(upstream.status()).toBe(200);
          const payload=superjson.deserialize<any>((await upstream.json()).result.data);
          expect(payload.total).toBe(201);expect(payload.rows).toHaveLength(100);
          expect(typeof payload.nextCursor).toBe("string");
          firstCursor=payload.nextCursor;firstPage=payload.rows.map((r:any)=>r.incident.id);
          inserted=await seed(1000,101,org.id,team.id,new Date("2026-01-03T00:00:00Z"));
          await route.fulfill({response:upstream});await upstream.dispose();
        }catch{handlerError=true;await route.abort().catch(()=>{});}
      });
      stage="initial PWA snapshot plus insertion";
      const nav=await page.goto(origin+"/");
      expect(nav.status()).toBe(200);expect(await nav.securityDetails()).not.toBeNull();
      await page.locator('input[autocomplete="username"]').fill(username);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await button("Entrar").click();
      await organization.waitFor();
      if(await organization.inputValue()!==String(org.id))await organization.selectOption(String(org.id));
      const authCookie=(await context.cookies(origin)).find((c:any)=>c.name===COOKIE_NAME);
      expect(Boolean(authCookie?.secure&&authCookie?.httpOnly)).toBe(true);
      await expect.poll(()=>cards.count(),{timeout:12000}).toBe(201);
      expect(await codeSet()).toEqual(new Set(initial));
      expect(firstPage).toHaveLength(100);expect(handlerError).toBe(false);
      expect(inserted).toHaveLength(101);expect(requestInputs.every(x=>x.snapshot===true)).toBe(true);
      expect(requestInputs.filter(x=>x.status===undefined).map(x=>x.cursor)).toEqual([false,true,true]);
      await page.unroute(path+"*");
      console.log("AXD_265_FROZEN_201_INSERT_101_PASS");
      stage="signed cursor rejects other scope and tamper";
      const get=(input:unknown,tenant:number)=>{
        const url=new URL(path);url.searchParams.set("input",JSON.stringify(superjson.serialize(input)));
        return fetch(url,{headers:{cookie:COOKIE_NAME+"="+authCookie.value,"x-organization-id":String(tenant)},redirect:"error",signal:AbortSignal.timeout(5000)});
      };
      const base={snapshot:true,page:1,pageSize:100,cursor:firstCursor};
      for(const [input,tenant] of [[{...base,status:"aceita"},org.id],[base,otherOrg.id],[{...base,cursor:firstCursor!.slice(0,-1)+(firstCursor!.endsWith("A")?"B":"A")},org.id]] as const){
        const denied=await get(input,tenant);
        expect(denied.ok).toBe(false);expect((await denied.json()).result).toBeUndefined();
      }
      console.log("AXD_265_CURSOR_SCOPE_TAMPER_PASS");
      stage="refresh includes new rows";
      await button("Atualizar").click();
      await expect.poll(()=>cards.count(),{timeout:12000}).toBe(302);
      expect(await codeSet()).toEqual(new Set([...initial,...inserted]));
      expect(await codeSet()).not.toContain(foreign[0]);
      console.log("AXD_265_FRESH_302_PASS");
      stage="revocation before next cursor page";
      const identity=await verifyLocalSessionToken(authCookie.value);expect(identity?.userId).toBe(agent.id);
      let revoked=false,authorizationStatus:number|undefined;
      let releaseFilters!:()=>void;
      const filterGate=new Promise<void>(resolve=>{releaseFilters=resolve;});
      await page.route(path+"*",async(route:any)=>{
        const input=parse(route.request().url());
        if(input.status!==undefined){await filterGate;await route.continue().catch(()=>{});return;}
        if(input.cursor!==undefined||revoked){await route.continue().catch(()=>{});return;}
        try{
          const upstream=await route.fetch({maxRetries:0,maxRedirects:0});authorizationStatus=upstream.status();
          expect(authorizationStatus).toBe(200);
          await db.update(localAuthSessions).set({revokedAt:new Date()}).where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity!.jti)));
          revoked=true;
          await route.fulfill({response:upstream});await upstream.dispose();
        }catch{handlerError=true;await route.abort().catch(()=>{});}
      });
      const deny=page.waitForResponse((r:any)=>r.url().startsWith(path)&&r.status()===401&&parse(r.url()).cursor!==undefined,{timeout:12000});
      try{await button("Atualizar").click();await deny;}finally{releaseFilters();}
      await page.getByRole("heading",{name:"Entrar na central",exact:true}).waitFor();
      expect(await cards.count()).toBe(0);expect(revoked).toBe(true);expect(handlerError).toBe(false);
      expect(authorizationStatus).toBe(200);
      await context.close();
      console.log("AXD_265_REVOKE_BETWEEN_PAGES_PASS");
      console.log("AXD_265_CURSOR_HTTPS_PASS");
    }catch{
      throw new Error("AXD_265_CURSOR_HTTPS_FAIL stage="+stage+" HTTP="+statuses.slice(-20).join(","));
    }finally{
      await browser?.close();if(child)await stopProbe(child);setDbForTesting(null);await dbClient.end();
    }
  },120000);
});
