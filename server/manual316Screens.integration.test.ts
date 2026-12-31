import { afterAll, describe, expect, it } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { eq } from "drizzle-orm";
import { users, teams, organizations, accessRoles, accessPermissions, rolePermissions,
  incidents } from "../drizzle/schema";
import { incidentTenantScopes } from "../drizzle/tenantScopeSchema";
import { hashLocalPassword } from "./localAuth";
import { assignUserRole, setDbForTesting } from "./dbLegacy";
import { COOKIE_NAME } from "../shared/const";

const enabled=process.env.AXE_316_CAPTURE==="1";
function settings(){
  const u=new URL(process.env.AXE_R004_MYSQL_TEST_DATABASE_URL??"");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||process.env.AXE_RUNTIME_ENV!=="homologation"||
    process.env.AXE_R004_MYSQL_TESTS!=="true"||!enabled||
    u.protocol!=="mysql:"||u.hostname!=="127.0.0.1"||u.pathname!=="/dispatch_r004_homologation"||
    u.username!=="r004_test"||!u.password||u.search||u.hash||!process.env.AXE_V8_TLS_DIR||
    !process.env.AXE_V8_BROWSER_DIST||!process.env.AXE_FIELD_BROWSER||!process.env.AXE_FIELD_CHROME||
    !process.env.NODE_EXTRA_CA_CERTS||!process.env.AXE_316_CENTRAL_DIST||!process.env.AXE_316_OUTPUT||!process.env.EXPECTED_CENTRAL_SHA||!process.env.EXPECTED_MOBILE_SHA)throw new Error("Dedicated HTTPS manual lab required");
  return {host:u.hostname,port:Number(u.port||3306),user:u.username,password:decodeURIComponent(u.password),
    database:"dispatch_r004_homologation",timezone:"Z",connectTimeout:10000,multipleStatements:false};
}
function startProbe(browserDist: string){
  const child=fork(fileURLToPath(new URL("./test/r004HttpProbe.ts",import.meta.url)),[],{
    execArgv:["--import","tsx"],stdio:["ignore","ignore","inherit","ipc"],
    env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:"test",AXE_RUNTIME_ENV:"homologation",
      DISPATCH_INCIDENT_SNAPSHOT_ENABLED:"1",AXE_R004_MYSQL_TESTS:"true",AXE_R004_MYSQL_TEST_DATABASE_URL:process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,
      DATABASE_URL:process.env.AXE_R004_MYSQL_TEST_DATABASE_URL,JWT_SECRET:process.env.JWT_SECRET,
      AXE_V8_TLS_DIR:process.env.AXE_V8_TLS_DIR,AXE_V8_BROWSER_DIST:browserDist}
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

// Capture the real compiled applications via the existing R004 HTTPS/rootRouter/MySQL test-only probe.
// This is visual evidence from seeded synthetic data, not a release gate or physical Android test.
describe.skipIf(!enabled)("#316 actual Central and Mobile screens (isolated)",()=>{
  afterAll(()=>setDbForTesting(null));
  it("captures original views and additional independent PWA states without exposing credentials or using production data",async()=>{
    const dbClient=await createConnection(settings());
    const db=drizzle({client:dbClient});
    const children:ChildProcess[]=[];
    const captures:Record<string,unknown>[]=[];
    let stage="database",browser:any;
    const out=process.env.AXE_316_OUTPUT!;
    const failures:string[]=[];
    let mysqlVersion="";
    async function writeManifest(complete=false){
      await writeFile(join(out,"manifest.json"),JSON.stringify({schemaVersion:1,issue:316,classification:complete?"LAB_SYNTHETIC_REAL_COMPILED_UI_COMPLETE_BATCH_NOT_RELEASE_APPROVAL":"LAB_SYNTHETIC_REAL_COMPILED_UI_PARTIAL_NOT_RELEASE_APPROVAL",
        centralSha:process.env.EXPECTED_CENTRAL_SHA,mobileSha:process.env.EXPECTED_MOBILE_SHA,runId:process.env.GITHUB_RUN_ID,
        mysqlVersion,centralMode:"Central real HTTPS/rootRouter",mobileMode:"PWA real HTTPS/rootRouter; viewport mobile, not physical device",failures,captures},null,2)+"\n");
    }
    function reportFailure(error:unknown){
      const kind=error instanceof Error&&["Error","TimeoutError","AssertionError"].includes(error.name)?error.name:"Unknown";
      failures.push(stage+" kind="+kind);
      console.log("AXD_316_CAPTURE_SUBFLOW_FAIL stage="+stage+" kind="+kind);
    }
    try{
      await dbClient.query("SET SESSION time_zone = '+00:00'");
      const [version]=await dbClient.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version");
      expect(version[0].db).toBe("dispatch_r004_homologation");
      expect(String(version[0].version)).toMatch(/^8\.4\./);
      mysqlVersion=String(version[0].version);
      const [tables]=await dbClient.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()");
      expect(Number(tables[0].n)).toBe(0);
      await migrate(db,{migrationsFolder:"drizzle"});setDbForTesting(db);
      const [org]=await db.insert(organizations).values({code:"manual_lab",name:"Empresa fictícia — treinamento"}).$returningId();
      const [team]=await db.insert(teams).values({code:"LAB-01",name:"Equipe de treinamento",agency:"Laboratório",organizationId:org.id}).$returningId();
      const [otherLocalTeam]=await db.insert(teams).values({code:"LAB-02",name:"Outra equipe local",agency:"Laboratório",organizationId:org.id}).$returningId();
      const [foreignOrg]=await db.insert(organizations).values({code:"manual_other",name:"Outra organização fictícia"}).$returningId();
      const [foreignTeam]=await db.insert(teams).values({code:"LAB-OTHER",name:"Equipe fora do escopo",agency:"Laboratório",organizationId:foreignOrg.id}).$returningId();
      const password="Manual-only-"+randomBytes(20).toString("hex");
      const passwordHash=await hashLocalPassword(password);
      async function actor(role:"agente"|"operador",name:string,codes:string[],key:string=role,scope:"equipe"|"organizacao"=role==="agente"?"equipe":"organizacao"){
        const username="manual_"+key;
        const [user]=await db.insert(users).values({name,openId:username,username,passwordHash,operationalRole:role,
          ...(role==="agente"?{teamId:team.id}:{})}).$returningId();
        const [accessRole]=await db.insert(accessRoles).values({code:"manual_"+key,name,defaultScope:scope}).$returningId();
        for(const code of codes){
          const [existing]=await db.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,code)).limit(1);
          const permission=existing??(await db.insert(accessPermissions).values({code,resource:code.split(".")[0],action:code.split(".")[1]}).$returningId())[0];
          await db.insert(rolePermissions).values({roleId:accessRole.id,permissionId:permission.id});
        }
        await assignUserRole({userId:user.id,actorUserId:user.id,organizationId:org.id,roleId:accessRole.id,
          ...(scope==="equipe"?{teamId:team.id}:{})});
        return {id:user.id,username};
      }
      const operator=await actor("operador","Operador de treinamento",["occurrences.view","occurrences.create","teams.view"]);
      const agent=await actor("agente","Agente de treinamento",["occurrences.view","occurrences.transition","occurrences.close"]);
      const teamOperator=await actor("operador","Operador de equipe sintética",["occurrences.view","teams.view"],"team_operator","equipe");
      const deniedOperator=await actor("operador","Operador sem consulta de ocorrências",["teams.view"],"denied_operator");
      const workflowOperator=await actor("operador","Operador de fluxo sintético",["occurrences.view","occurrences.create","occurrences.edit","occurrences.transition","teams.view"],"workflow_operator");
      const [incident]=await db.insert(incidents).values({
        code:"TREINO-001",status:"aceita",priority:"media",category:"Atendimento demonstrativo",
        description:"Ocorrência fictícia para instrução.",address:"Local fictício — treinamento",
        latitude:"0",longitude:"0",assignedTeamId:team.id,createdByUserId:operator.id
      }).$returningId();
      await db.insert(incidentTenantScopes).values({incidentId:incident.id,organizationId:org.id});
      const [foreignUnassigned]=await db.insert(incidents).values({code:"TREINO-EXTERNA",status:"triagem",priority:"media",category:"Triagem externa fictícia",description:"Registro de outra organização.",address:"Local fictício",latitude:"0",longitude:"0",createdByUserId:operator.id}).$returningId();
      await db.insert(incidentTenantScopes).values({incidentId:foreignUnassigned.id,organizationId:foreignOrg.id});
      await mkdir(out,{recursive:true});
      const {chromium}=await import(process.env.AXE_FIELD_BROWSER!);
      browser=await chromium.launch({headless:true,executablePath:process.env.AXE_FIELD_CHROME});
      async function open(dist:string,width:number,height:number){
        const probe=startProbe(dist);children.push(probe.child);
        const origin="https://127.0.0.1:"+await probe.ready;
        const context=await browser.newContext({serviceWorkers:"block",viewport:{width,height},deviceScaleFactor:1,ignoreHTTPSErrors:false});
        await context.route("**/*",(route:any)=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
        const page=await context.newPage();page.setDefaultTimeout(15000);
        return {page,context,origin};
      }
      async function capture(page:any,id:string,app:"central"|"mobile-pwa",target:any,fixtureState?:string){
        stage="capture "+id;
        stage="capture "+id+" visible";
        await target.waitFor({state:"visible"});
        stage="capture "+id+" scroll";
        await target.scrollIntoViewIfNeeded();
        stage="capture "+id+" fonts";
        await page.evaluate(async()=>{await document.fonts.ready;});
        await page.waitForTimeout(250);
        stage="capture "+id+" sanitization";
        const passwordExposed=await page.locator('input[type="password"]').evaluateAll((nodes:HTMLInputElement[])=>nodes.some(n=>n.value.length>0));
        expect(passwordExposed).toBe(false);
        stage="capture "+id+" geometry";
        const box=await target.boundingBox();
        const viewport=page.viewportSize();
        expect(box).not.toBeNull();
        expect(viewport).not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x+box.width).toBeLessThanOrEqual(viewport.width+1);
        expect(box.y+box.height).toBeLessThanOrEqual(viewport.height+1);
        const file=id+".png";
        stage="capture "+id+" PNG";
        const data:Buffer=await page.screenshot({path:join(out,file),animations:"disabled"});
        captures.push({id,app,file,viewport,targetBox:box,...(fixtureState?{fixtureState,observedOnly:true}:{}),sha256:createHash("sha256").update(data).digest("hex"),bytes:data.length,capturedAtUtc:new Date().toISOString()});
        await writeManifest();
        console.log("AXD_316_CAPTURE_CREATED "+id);
      }
      async function login(page:any,username:string){
        await page.locator('input[autocomplete="username"]').fill(username);
        await page.locator('input[autocomplete="current-password"]').fill(password);
        await page.getByRole("button",{name:"Entrar",exact:true}).click();
      }
      try{
      stage="central login";
      const central=await open(process.env.AXE_316_CENTRAL_DIST!,1440,1000);
      const centralNav=await central.page.goto(central.origin+"/login");
      expect(centralNav.status()).toBe(200);expect(await centralNav.securityDetails()).not.toBeNull();
      const enter=central.page.getByRole("button",{name:"Entrar",exact:true});
      await expect.poll(()=>enter.isEnabled(),{timeout:15000}).toBe(true);
      await capture(central.page,"C01","central",enter);
      stage="central login submit";
      await login(central.page,operator.username);
      stage="central login session cookie";
      await expect.poll(async()=>Boolean((await central.context.cookies(central.origin)).find((c:any)=>c.name===COOKIE_NAME&&c.secure&&c.httpOnly)),{timeout:15000}).toBe(true);
      stage="central post-login secured document";
      await central.page.goto(central.origin+"/",{waitUntil:"domcontentloaded"});
      const menu=central.page.getByRole("button",{name:"Ocorrências",exact:true});
      stage="central operational menu";
      // Diagnose only status, sanitized tRPC code and row count (no request/body/user data logged).
      central.page.on("response",async(response:any)=>{
        try{
          const methods=new URL(response.url()).pathname.split("/").at(-1)?.split(",")??[];
          const index=methods.indexOf("incidents.list");if(index<0)return;
          const body=await response.json();const item=Array.isArray(body)?body[index]:body;
          const rows=item?.result?.data?.json?.rows;
          const raw=item?.error?.json?.data?.code;
          const code=typeof raw==="string"&&/^[A-Z_]+$/.test(raw)?raw:"none";
          console.log("AXD_316_CENTRAL_LIST status="+response.status()+" code="+code+" rows="+(Array.isArray(rows)?rows.length:"unknown"));
        }catch{console.log("AXD_316_CENTRAL_LIST response-unavailable");}
      });
      await menu.click();
      await central.page.getByRole("heading",{name:"Ocorrências",exact:true}).waitFor();
      stage="central #317 explicit authorized team";
      // Confirm the specific server rejection, not just the generic transport status.
      await central.page.getByRole("alert").filter({hasText:"Selecione uma equipe dentro do seu escopo"}).waitFor();
      const teamFilter=central.page.getByLabel("Equipe",{exact:true});
      await expect.poll(()=>teamFilter.locator("option").count()).toBe(4);
      expect(await teamFilter.locator("option").allTextContents()).not.toContain("LAB-OTHER — Equipe fora do escopo");
      await teamFilter.selectOption(String(team.id));
      stage="central synthetic incident row";
      await central.page.locator("tbody tr").filter({hasText:"TREINO-001"}).waitFor();
      const foreignResult=await central.page.evaluate(async(teamId:number)=>{
        const input=encodeURIComponent(JSON.stringify({json:{page:1,pageSize:20,teamId}}));
        const response=await fetch("/api/trpc/incidents.list?input="+input,{credentials:"same-origin"});
        const body=await response.json();
        return {code:body?.error?.json?.data?.code??null,hasResult:!!body?.result};
      },foreignTeam.id);
      expect(foreignResult).toEqual({code:"FORBIDDEN",hasResult:false});
      await central.page.getByRole("button",{name:"Limpar",exact:true}).click();
      expect(await teamFilter.inputValue()).toBe(String(team.id));
      await central.page.locator("tbody tr").filter({hasText:"TREINO-001"}).waitFor();
      console.log("AXD_317_SCOPED_OPERATOR_EXPLICIT_TEAM_AND_FOREIGN_DENIAL_PASS");
      // Visual regression detected in O01: manual mode must not advertise polling.
      stage="central refresh mode label";
      const refreshMode=central.page.getByRole("combobox",{name:"Intervalo de atualização automática"});
      await refreshMode.click();
      await central.page.getByRole("option",{name:"Somente manual",exact:true}).click();
      await central.page.getByText("Atualização manual",{exact:true}).waitFor();
      expect(await central.page.getByText("Atualização automática",{exact:true}).count()).toBe(0);
      await refreshMode.click();
      await central.page.getByRole("option",{name:"A cada 10 segundos",exact:true}).click();
      await central.page.getByText("Atualização automática",{exact:true}).waitFor();
      expect(await central.page.getByText("Atualização manual",{exact:true}).count()).toBe(0);
      await refreshMode.click();
      await central.page.getByRole("option",{name:"Somente manual",exact:true}).click();
      await central.page.getByText("Atualização manual",{exact:true}).waitFor();
      expect(await central.page.getByText("Atualização automática",{exact:true}).count()).toBe(0);
      console.log("AXD_318_REFRESH_MODE_LABEL_PASS");
      const newIncident=central.page.getByRole("button",{name:"Nova ocorrência",exact:true});
      await capture(central.page,"O01","central",newIncident);
      stage="central form";
      await newIncident.click();
      const dialog=central.page.getByRole("dialog");
      await dialog.getByLabel("Tipificação").fill("Treinamento");
      await dialog.getByLabel("Local da ocorrência").fill("Local fictício");
      await dialog.getByLabel("Latitude",{exact:true}).fill("0");
      await dialog.getByLabel("Longitude",{exact:true}).fill("0");
      await dialog.getByLabel("Descrição inicial").fill("Exemplo fictício; não enviado.");
      await capture(central.page,"O02","central",dialog.getByRole("button",{name:"Criar ocorrência",exact:true}));
      await dialog.getByRole("button",{name:"Cancelar",exact:true}).click();
      await central.context.close();
      }catch(error){reportFailure(error);}
      // Additional #317 cases: independent authenticated sessions, no changes to production grants.
      for(const testActor of [{actor:teamOperator,allowed:true},{actor:deniedOperator,allowed:false}]){
        let scopeContext:any;
        try{
          stage=testActor.allowed?"#317 team-scoped operator":"#317 operator without occurrence permission";
          const scoped=await open(process.env.AXE_316_CENTRAL_DIST!,1440,1000);
          scopeContext=scoped.context;
          await scoped.page.goto(scoped.origin+"/login");
          await expect.poll(()=>scoped.page.getByRole("button",{name:"Entrar",exact:true}).isEnabled()).toBe(true);
          await login(scoped.page,testActor.actor.username);
          await expect.poll(async()=>Boolean((await scoped.context.cookies(scoped.origin)).find((c:any)=>c.name===COOKIE_NAME&&c.secure&&c.httpOnly)),{timeout:15000}).toBe(true);
          await scoped.page.goto(scoped.origin+"/",{waitUntil:"domcontentloaded"});
          async function queryTeam(id:number){
            return scoped.page.evaluate(async(teamId:number)=>{
              const input=encodeURIComponent(JSON.stringify({json:{page:1,pageSize:20,teamId}}));
              const response=await fetch("/api/trpc/incidents.list?input="+input,{credentials:"same-origin"});
              const body=await response.json();
              const rows=body?.result?.data?.json?.rows;
              return {status:response.status,code:body?.error?.json?.data?.code??null,hasResult:!!body?.result,codes:Array.isArray(rows)?rows.map((row:any)=>row.incident.code):[]};
            },id);
          }
          const unassignedDenied=await scoped.page.evaluate(async()=>{
            const input=encodeURIComponent(JSON.stringify({json:{page:1,pageSize:20,unassignedOnly:true}}));
            const response=await fetch("/api/trpc/incidents.list?input="+input,{credentials:"same-origin"});const payload=await response.json();
            return {status:response.status,code:payload?.error?.json?.data?.code??null,hasResult:!!payload?.result};
          });
          expect(unassignedDenied).toEqual({status:403,code:"FORBIDDEN",hasResult:false});
          if(testActor.allowed){
            await scoped.page.getByRole("button",{name:"Ocorrências",exact:true}).click();
            await scoped.page.getByRole("heading",{name:"Ocorrências",exact:true}).waitFor();
            const selector=scoped.page.getByLabel("Equipe",{exact:true});
            await expect.poll(()=>selector.locator("option").count()).toBe(2);
            expect(await selector.locator("option").evaluateAll((nodes:HTMLOptionElement[])=>nodes.map(n=>n.value))).toEqual(["all",String(team.id)]);
            await selector.selectOption(String(team.id));
            await scoped.page.locator("tbody tr").filter({hasText:"TREINO-001"}).waitFor();
            expect(await queryTeam(team.id)).toEqual({status:200,code:null,hasResult:true,codes:["TREINO-001"]});
            expect(await queryTeam(otherLocalTeam.id)).toEqual({status:403,code:"FORBIDDEN",hasResult:false,codes:[]});
            expect(await queryTeam(foreignTeam.id)).toEqual({status:403,code:"FORBIDDEN",hasResult:false,codes:[]});
            console.log("AXD_317_TEAM_SCOPE_AND_LOCAL_FOREIGN_DENIAL_PASS");
          }else{
            expect(await queryTeam(team.id)).toEqual({status:403,code:"FORBIDDEN",hasResult:false,codes:[]});
            console.log("AXD_317_NO_OCCURRENCE_PERMISSION_DENIAL_PASS");
          }
        }catch(error){reportFailure(error);}
        finally{await scopeContext?.close();}
      }
      // O03–O05: real create/triage in the isolated database, with permission limited to this organization.
      let workflowContext:any;
      try{
        stage="O03 operator login";
        const workflow=await open(process.env.AXE_316_CENTRAL_DIST!,1440,1000);
        workflowContext=workflow.context;
        await workflow.page.goto(workflow.origin+"/login");
        await expect.poll(()=>workflow.page.getByRole("button",{name:"Entrar",exact:true}).isEnabled()).toBe(true);
        await login(workflow.page,workflowOperator.username);
        await expect.poll(async()=>Boolean((await workflow.context.cookies(workflow.origin)).find((c:any)=>c.name===COOKIE_NAME&&c.secure&&c.httpOnly)),{timeout:15000}).toBe(true);
        await workflow.page.goto(workflow.origin+"/",{waitUntil:"domcontentloaded"});
        await workflow.page.getByRole("button",{name:"Ocorrências",exact:true}).click();
        await workflow.page.getByRole("heading",{name:"Ocorrências",exact:true}).waitFor();
        const selector=workflow.page.getByLabel("Equipe",{exact:true});
        await expect.poll(()=>selector.locator("option").count()).toBe(4);
        await selector.selectOption(String(team.id));
        await workflow.page.locator("tbody tr").filter({hasText:"TREINO-001"}).waitFor();
        stage="O03 real create";
        await workflow.page.getByRole("button",{name:"Nova ocorrência",exact:true}).click();
        const createDialog=workflow.page.getByRole("dialog");
        const category="Teste de triagem do manual";
        await createDialog.getByLabel("Tipificação").fill(category);
        await createDialog.getByLabel("Local da ocorrência").fill("Local fictício — laboratório");
        await createDialog.getByLabel("Latitude",{exact:true}).fill("0");
        await createDialog.getByLabel("Longitude",{exact:true}).fill("0");
        await createDialog.getByLabel("Descrição inicial").fill("Ocorrência sintética registrada no laboratório isolado.");
        await createDialog.getByRole("button",{name:"Criar ocorrência",exact:true}).click();
        await createDialog.waitFor({state:"hidden"});
        const readCreated=()=>db.select().from(incidents).where(eq(incidents.category,category));
        await expect.poll(async()=>(await readCreated()).length).toBe(1);
        const [created]=await readCreated();
        expect(created.status).toBe("triagem");
        expect(created.assignedTeamId).toBeNull();
        expect(created.createdByUserId).toBe(workflowOperator.id);
        const ownership=await db.select().from(incidentTenantScopes).where(eq(incidentTenantScopes.incidentId,created.id));
        expect(ownership.map(row=>row.organizationId)).toEqual([org.id]);
        console.log("AXD_316_O03_CREATE_TRIAGE_PERSISTED_PASS");
        stage="O03 created incident discoverable in authorized queue";
        const createdRow=workflow.page.locator("tbody tr").filter({hasText:created.code});
        // An explicit unassigned-only queue, never an unrestricted organizational/tenant bypass.
        await selector.selectOption("unassigned");
        await createdRow.waitFor({state:"visible"});
        await expect.poll(()=>createdRow.innerText()).toContain("Em triagem");
        expect(await workflow.page.locator("tbody tr").filter({hasText:"TREINO-001"}).count()).toBe(0);
        expect(await workflow.page.locator("tbody tr").filter({hasText:"TREINO-EXTERNA"}).count()).toBe(0);
        const unassignedResult=await workflow.page.evaluate(async(teamId:number)=>{
          async function list(params:Record<string,unknown>){
            const input=encodeURIComponent(JSON.stringify({json:{page:1,pageSize:20,...params}}));
            const response=await fetch("/api/trpc/incidents.list?input="+input,{credentials:"same-origin"});const payload=await response.json();
            const rows=payload?.result?.data?.json?.rows;
            return {status:response.status,code:payload?.error?.json?.data?.code??null,codes:Array.isArray(rows)?rows.map((row:any)=>row.incident.code):[]};
          }
          return {unassigned:await list({unassignedOnly:true}),combined:await list({unassignedOnly:true,teamId}),snapshot:await list({unassignedOnly:true,snapshot:true})};
        },team.id);
        expect(unassignedResult.unassigned).toEqual({status:200,code:null,codes:[created.code]});
        expect(unassignedResult.combined.status).toBe(400);
        expect(unassignedResult.snapshot.status).toBe(400);
        console.log("AXD_319_UNASSIGNED_QUEUE_ISOLATION_PASS");
        await capture(workflow.page,"O03","central",createdRow);
        workflow.page.on("response",async(response:any)=>{
          try{
            const methods=new URL(response.url()).pathname.split("/").at(-1)?.split(",")??[];
            for(const method of ["incidents.get","incidents.timeline"]){
              const index=methods.indexOf(method);if(index<0)continue;
              const body=await response.json();const item=Array.isArray(body)?body[index]:body;
              const code=item?.error?.json?.data?.code;
              console.log("AXD_319_DETAIL "+method+" status="+response.status()+" code="+(typeof code==="string"&&/^[A-Z_]+$/.test(code)?code:"none"));
            }
          }catch{console.log("AXD_319_DETAIL response-unavailable");}
        });
        await createdRow.click();
        stage="O04 real authorized detail";
        stage="O04 detail heading";
        await workflow.page.getByRole("heading",{name:category,exact:true}).waitFor();
        stage="O04 timeline heading";
        await workflow.page.getByRole("heading",{name:"Cronologia",exact:true}).waitFor();
        stage="O04 edit button";
        await workflow.page.getByRole("button",{name:"Editar dados",exact:true}).waitFor();
        await capture(workflow.page,"O04","central",workflow.page.getByRole("heading",{name:"Cronologia",exact:true}));
        stage="O05 real triage transition";
        await workflow.page.getByRole("button",{name:"Atualizar situação",exact:true}).click();
        const transitionDialog=workflow.page.getByRole("dialog");
        await transitionDialog.getByRole("combobox").click();
        await workflow.page.getByRole("option",{name:"Aguardando despacho",exact:true}).click();
        await transitionDialog.getByPlaceholder("Informe o motivo ou a atualização relevante.").fill("Encaminhamento sintético de triagem.");
        const confirm=transitionDialog.getByRole("button",{name:"Confirmar alteração",exact:true});
        await expect.poll(()=>confirm.isEnabled()).toBe(true);
        await capture(workflow.page,"O05","central",confirm);
        await confirm.click();
        await transitionDialog.waitFor({state:"hidden"});
        await expect.poll(async()=>(await readCreated())[0]?.status).toBe("aguardando_despacho");
        await workflow.page.getByText("Encaminhamento sintético de triagem.",{exact:false}).first().waitFor();
        console.log("AXD_316_O05_TRIAGE_TRANSITION_PERSISTED_PASS");
      }catch(error){reportFailure(error);}
      finally{await workflowContext?.close();}
      // Run the independent Mobile path even when the Central capture stops.
      let mobileContext:any;
      try{
      stage="mobile login";
      const mobile=await open(process.env.AXE_V8_BROWSER_DIST!,412,915);
      mobileContext=mobile.context;
      const nav=await mobile.page.goto(mobile.origin+"/");
      expect(nav.status()).toBe(200);expect(await nav.securityDetails()).not.toBeNull();
      const mobileEnter=mobile.page.getByRole("button",{name:"Entrar",exact:true});
      await expect.poll(()=>mobileEnter.isEnabled(),{timeout:15000}).toBe(true);
      await capture(mobile.page,"M01","mobile-pwa",mobileEnter);
      stage="mobile login submit";
      await login(mobile.page,agent.username);
      stage="mobile authorized company";
      const company=mobile.page.locator("#organization");
      await company.waitFor();
      if(await company.inputValue()!==String(org.id))await company.selectOption(String(org.id));
      const agentUnassigned=await mobile.page.evaluate(async()=>{
        const input=encodeURIComponent(JSON.stringify({json:{page:1,pageSize:20,unassignedOnly:true}}));
        const response=await fetch("/api/trpc/incidents.list?input="+input,{credentials:"same-origin"});
        const body=await response.json();return {status:response.status,code:body?.error?.json?.data?.code??null,hasResult:!!body?.result};
      });
      expect(agentUnassigned).toEqual({status:403,code:"FORBIDDEN",hasResult:false});
      console.log("AXD_319_AGENT_UNASSIGNED_DENIAL_PASS");
      stage="mobile assigned incident";
      const card=mobile.page.locator("button.incident-card");
      await expect.poll(()=>card.count(),{timeout:15000}).toBe(1);
      await expect.poll(()=>card.innerText(),{timeout:15000}).toContain("TREINO-001");
      await capture(mobile.page,"M02","mobile-pwa",company);
      await capture(mobile.page,"M03","mobile-pwa",card);
      stage="mobile open card";
      await card.click();
      const start=mobile.page.getByRole("button",{name:"Iniciar/Retomar",exact:true});
      await mobile.page.locator(".note-label textarea").fill("Registro sintético de treinamento.");
      await expect.poll(()=>start.isEnabled(),{timeout:15000}).toBe(true);
      await capture(mobile.page,"M05","mobile-pwa",start);
      await capture(mobile.page,"M06","mobile-pwa",mobile.page.getByLabel("Compartilhar localização enquanto o aplicativo estiver ativo"));
      const summary=mobile.page.getByRole("heading",{name:"Persistência opcional",exact:true}).locator("..").locator("..");
      await capture(mobile.page,"M10-config","mobile-pwa",summary,"aceita; resumo apenas exibido");
      }catch(error){reportFailure(error);}
      finally{await mobileContext?.close();}
      // Additional fixture states use independent browser contexts. Seeding here is
      // deliberately NOT a user transition, and no action button is pressed.
      const variants = [
        {status:"despachada",views:[{id:"M04",button:"Aceitar despacho",group:true}]},
        {status:"em_atendimento",views:[{id:"M05-pausa",button:"Pausar",group:false},{id:"M07",button:"Concluir",group:false}]},
        {status:"pausada",views:[{id:"M05-retomada",button:"Iniciar/Retomar",group:false}]},
      ] as const;
      for(const fixture of variants){
        let variantContext:any;
        try{
          stage="mobile isolated fixture "+fixture.status;
          await db.update(incidents).set({status:fixture.status}).where(eq(incidents.id,incident.id));
          const mobile=await open(process.env.AXE_V8_BROWSER_DIST!,412,915);
          variantContext=mobile.context;
          const nav=await mobile.page.goto(mobile.origin+"/");
          expect(nav.status()).toBe(200);expect(await nav.securityDetails()).not.toBeNull();
          const enter=mobile.page.getByRole("button",{name:"Entrar",exact:true});
          await expect.poll(()=>enter.isEnabled(),{timeout:15000}).toBe(true);
          await login(mobile.page,agent.username);
          const company=mobile.page.locator("#organization");
          await company.waitFor();
          if(await company.inputValue()!==String(org.id))await company.selectOption(String(org.id));
          const card=mobile.page.locator("button.incident-card");
          await expect.poll(()=>card.count(),{timeout:15000}).toBe(1);
          await expect.poll(()=>card.innerText(),{timeout:15000}).toContain("TREINO-001");
          await card.click();
          if(fixture.status!=="despachada"){
            await mobile.page.locator(".note-label textarea").fill("Registro sintético de treinamento.");
          }
          for(const view of fixture.views){
            stage="mobile fixture "+view.id;
            const button=mobile.page.getByRole("button",{name:view.button,exact:true});
            await expect.poll(()=>button.isEnabled(),{timeout:15000}).toBe(true);
            if(view.group){
              const refuse=mobile.page.getByRole("button",{name:"Recusar",exact:true});
              await expect.poll(()=>refuse.isEnabled(),{timeout:15000}).toBe(true);
            }
            await capture(mobile.page,view.id,"mobile-pwa",view.group?button.locator(".."):button,fixture.status);
          }
        }catch(error){reportFailure(error);}
        finally{await variantContext?.close();}
      }
      // An unsuccessful flow is not converted into a pass. The partial manifest
      // explicitly lists only captured files and the failed stages.
      await writeManifest();
      stage="batch completeness";
      expect(failures).toEqual([]);
      expect(captures.map(c=>c.id)).toEqual(["C01","O01","O02","O03","O04","O05","M01","M02","M03","M05","M06","M10-config","M04","M05-pausa","M07","M05-retomada"]);
      await writeManifest(true);
      console.log("AXD_316_CAPTURE_BATCH2_PASS");
    }catch(error){
      // No raw browser exception text (may contain input values or server details).
      const kind=error instanceof Error&&["Error","TimeoutError","AssertionError"].includes(error.name)?error.name:"Unknown";
      throw new Error("AXD_316_CAPTURE_BATCH2_FAIL stage="+stage+" kind="+kind);
    }finally{
      await browser?.close();
      for(const child of children)await stopProbe(child);
      setDbForTesting(null);await dbClient.end();
    }
  },300000);
});
