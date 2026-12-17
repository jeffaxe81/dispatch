import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection, type Connection } from "mysql2/promise";
import { createPool, type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
import { router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { COOKIE_NAME } from "../shared/const";
import { setDbForTesting } from "./db";
import { authenticateLocalRequest, createLocalSessionToken, verifyLocalSessionToken } from "./localAuth";
import { hashLocalSessionId, revokeLocalAuthSession } from "./localAuthSessions";
import { createWorkShiftOperationsRouter } from "./workShiftOperationsRouter";
import { workShiftOperationsRouterDependencies as operations } from "./workShiftOperationsRuntime";
import { assertEmptyWorkShiftSchema, getWorkShiftMysqlTestSettings } from "./test/workShiftMysqlEnvironment";

const settings=getWorkShiftMysqlTestSettings(process.env);
const root=router({workShiftOperations:createWorkShiftOperationsRouter(operations)});
let observer:Connection;
let pool:Pool;
let orgA=0,orgB=0,teamA=0,teamA2=0,teamB=0,actorA=0,actorA2=0,viewer=0,actorB=0;
let tokenA="",tokenA2="",tokenViewer="",tokenMixed="",tokenOrgManager="";
let orgManager=0;
const fixtureHash="synthetic-hash-only-for-test-session";
let sequence=0;

async function insert(sql:string,args:Array<string|number|null>){
  const [result]=await observer.execute<ResultSetHeader>(sql,args);
  expect(result.insertId).toBeGreaterThan(0);
  return result.insertId;
}
async function createPending(tenantId=orgA,teamId=teamA,userId=actorA){
  return insert("INSERT INTO work_shift_pending_items (tenant_id,user_id,team_id,anomaly_type,dedupe_key,reference_id,window_key,detected_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())",
    [tenantId,userId,teamId,"missing_start","fixture-"+(++sequence),"assignment:1","window"]);
}
async function state(id:number){
  const [rows]=await observer.execute<RowDataPacket[]>("SELECT status, version FROM work_shift_pending_items WHERE id=?",[id]);
  const [history]=await observer.execute<RowDataPacket[]>("SELECT from_status,to_status,actor_user_id,before_data,after_data FROM work_shift_pending_history WHERE pending_item_id=?",[id]);
  return {row:rows[0],history};
}
async function invoke(token:string,tenantId:number,procedure:string,input:unknown){
  const headers={cookie:COOKIE_NAME+"="+token,"x-organization-id":String(tenantId),"content-type":"application/json"};
  const req=new Request("http://127.0.0.1/api/trpc/workShiftOperations."+procedure,{method:"POST",headers,body:JSON.stringify(superjson.serialize(input))});
  const request={headers} as unknown as TrpcContext["req"];
  const response=await fetchRequestHandler({
    router:root,endpoint:"/api/trpc",req,
    createContext:async()=>({user:await authenticateLocalRequest(request),req:request,res:{} as TrpcContext["res"]}),
  });
  const body=await response.json() as {result?:{data?:ReturnType<typeof superjson.serialize>};error?:{json?:{data?:{code?:string}};data?:{code?:string}}};
  return {status:response.status,code:body.error?.json?.data?.code??body.error?.data?.code,
    result:body.result?.data===undefined?undefined:superjson.deserialize(body.result.data)};
}
const claim=(token:string,tenantId:number,teamId:number,id:number,expectedVersion=1)=>
  invoke(token,tenantId,"claim",{pendingId:id,teamId,expectedVersion});

beforeAll(async()=>{
  observer=await createConnection(settings);
  await observer.query("SET SESSION time_zone = '+00:00'");
  const [rows]=await observer.query<RowDataPacket[]>("SELECT count(*) AS total FROM information_schema.tables WHERE table_schema=DATABASE()");
  assertEmptyWorkShiftSchema(String(settings.database),Number(rows[0]?.total??-1));
  await migrate(drizzle({client:observer}),{migrationsFolder:"drizzle"});
  pool=createPool({...settings,connectionLimit:8});
  setDbForTesting(drizzle({client:pool}));
  orgA=await insert("INSERT INTO organizations (code,name) VALUES (?,?)",["WS-A","Organização A"]);
  orgB=await insert("INSERT INTO organizations (code,name) VALUES (?,?)",["WS-B","Organização B"]);
  const team=(tenant:number,code:string)=>insert("INSERT INTO teams (code,name,agency,organization_id) VALUES (?,?,?,?)",[code,code,"Laboratório",tenant]);
  teamA=await team(orgA,"WS-A1");teamA2=await team(orgA,"WS-A2");teamB=await team(orgB,"WS-B1");
  const user=(code:string,teamId:number)=>insert("INSERT INTO users (openId,name,teamId,active,password_hash) VALUES (?,?,?,true,?)",[code,code,teamId,fixtureHash]);
  actorA=await user("ws-actor-a",teamA);actorA2=await user("ws-actor-a2",teamA);
  viewer=await user("ws-viewer",teamA);actorB=await user("ws-actor-b",teamB);
  const mixed=await user("ws-mixed",teamA);
  orgManager=await user("ws-org-manager",teamA);
  const manageRole=await insert("INSERT INTO access_roles (code,name,role_scope) VALUES (?,?,?)",["ws_manager_ci","Gestor CI","equipe"]);
  const viewRole=await insert("INSERT INTO access_roles (code,name,role_scope) VALUES (?,?,?)",["ws_viewer_ci","Consulta CI","equipe"]);
  const globalViewRole=await insert("INSERT INTO access_roles (code,name,role_scope) VALUES (?,?,?)",["ws_global_view_ci","Consulta global CI","global"]);
  const orgManageRole=await insert("INSERT INTO access_roles (code,name,role_scope) VALUES (?,?,?)",["ws_org_manager_ci","Gestor empresa CI","organizacao"]);
  for(const action of ["view","manage"]){
    await observer.execute("INSERT INTO access_permissions (code,resource,action) VALUES (?,?,?) ON DUPLICATE KEY UPDATE active=true",["work_shift_operations."+action,"work_shift_operations",action]);
    const [perms]=await observer.execute<RowDataPacket[]>("SELECT id FROM access_permissions WHERE code=?",["work_shift_operations."+action]);
    const permissionId=Number(perms[0].id);
    await insert("INSERT INTO role_permissions (role_id,permission_id) VALUES (?,?)",[manageRole,permissionId]);
    await insert("INSERT INTO role_permissions (role_id,permission_id) VALUES (?,?)",[orgManageRole,permissionId]);
    if(action==="view"){
      await insert("INSERT INTO role_permissions (role_id,permission_id) VALUES (?,?)",[viewRole,permissionId]);
      await insert("INSERT INTO role_permissions (role_id,permission_id) VALUES (?,?)",[globalViewRole,permissionId]);
    }
  }
  for(const [userId,roleId,organizationId,teamId] of [[actorA,manageRole,orgA,teamA],[actorA2,manageRole,orgA,teamA],[viewer,viewRole,orgA,teamA],[actorB,manageRole,orgB,teamB]]){
    await insert("INSERT INTO user_role_assignments (user_id,role_id,organization_id,team_id,active,active_user_id) VALUES (?,?,?,?,true,?)",[userId,roleId,organizationId,teamId,userId]);
  }
  await insert("INSERT INTO user_role_assignments (user_id,role_id,organization_id,team_id,active,active_user_id) VALUES (?,?,?,?,true,?)",[mixed,manageRole,orgA,teamA,mixed]);
  // Simulate old/imported active grants with a missing unique active-user marker.
  await insert("INSERT INTO user_role_assignments (user_id,role_id,organization_id,team_id,active,active_user_id) VALUES (?,?,?,?,true,?)",[mixed,viewRole,orgA,teamA2,null]);
  await insert("INSERT INTO user_role_assignments (user_id,role_id,organization_id,team_id,active,active_user_id) VALUES (?,?,?,?,true,?)",[mixed,globalViewRole,null,null,null]);
  await insert("INSERT INTO user_role_assignments (user_id,role_id,organization_id,team_id,active,active_user_id) VALUES (?,?,?,?,true,?)",[orgManager,orgManageRole,orgA,null,orgManager]);
  tokenMixed=await createLocalSessionToken(mixed,fixtureHash);
  tokenOrgManager=await createLocalSessionToken(orgManager,fixtureHash);
  tokenA=await createLocalSessionToken(actorA,fixtureHash);
  tokenA2=await createLocalSessionToken(actorA2,fixtureHash);
  tokenViewer=await createLocalSessionToken(viewer,fixtureHash);
},120_000);

afterAll(async()=>{
  setDbForTesting(null);
  if(pool)await new Promise<void>((resolve,reject)=>pool.end(error=>error?reject(error):resolve()));
  if(observer)await observer.end();
});

describe("MySQL 8.4 work shift operations / real HTTP, RBAC, isolation, replay and revocation",()=>{
  it("serializes competing authorized HTTP mutations and records exactly one audit entry",async()=>{
    const id=await createPending();
    const results=await Promise.all([claim(tokenA,orgA,teamA,id),claim(tokenA2,orgA,teamA,id)]);
    expect(results.map(x=>x.status).sort()).toEqual([200,409]);
    expect(results.find(x=>x.status===409)?.code).toBe("CONFLICT");
    const current=await state(id);
    expect(current.row).toMatchObject({status:"in_review",version:2});
    expect(current.history).toHaveLength(1);
    expect(current.history[0]).toMatchObject({from_status:"open",to_status:"in_review"});
    expect(current.history[0].before_data.version).toBe(1);
    expect(current.history[0].after_data.version).toBe(2);
    expect((await claim(tokenA,orgA,teamA,id)).status).toBe(409);
    expect((await state(id)).history).toHaveLength(1);
  });
  it("enforces RBAC and both tenant/team scopes at HTTP and persistence boundaries",async()=>{
    const sameTenant=await createPending(orgA,teamA2,actorA);
    const outside=await createPending(orgB,teamB,actorB);
    const own=await createPending();
    expect((await claim(tokenViewer,orgA,teamA,own)).status).toBe(403);
    expect((await claim(tokenA,orgB,teamB,outside)).status).toBe(403);
    expect((await claim(tokenA,orgA,teamA2,sameTenant)).status).toBe(403);
    expect(await claim(tokenA,orgA,teamA,sameTenant)).toMatchObject({status:200,result:null});
    expect(await claim(tokenA,orgA,teamA,outside)).toMatchObject({status:200,result:null});
    for(const id of [sameTenant,outside,own]){
      const current=await state(id);expect(current.row).toMatchObject({status:"open",version:1});expect(current.history).toHaveLength(0);
    }
  });
  it("does not combine a manage permission with another role's team or global read grant",async()=>{
    const own=await createPending();
    const foreignTeam=await createPending(orgA,teamA2,actorA);
    const foreignTenant=await createPending(orgB,teamB,actorB);
    expect((await claim(tokenMixed,orgA,teamA,own)).status).toBe(200);
    expect((await claim(tokenMixed,orgA,teamA2,foreignTeam)).status).toBe(403);
    expect((await claim(tokenMixed,orgB,teamB,foreignTenant)).status).toBe(403);
    expect((await invoke(tokenMixed,orgA,"claim",{pendingId:foreignTeam,expectedVersion:1})).status).toBe(400);
    for(const id of [foreignTeam,foreignTenant]){
      const current=await state(id);expect(current.row).toMatchObject({status:"open",version:1});expect(current.history).toHaveLength(0);
    }
  });
  it("enforces tenant-wide SLA permission and rejects a revoked session at the SQL write boundary", async()=>{
    const input={criticalAfterMinutes:30,anomalyType:"ws-ci-only"};
    expect((await invoke(tokenA,orgA,"slaPolicies.upsert",{...input,teamId:teamA})).status).toBe(403);
    expect((await invoke(tokenOrgManager,orgA,"slaPolicies.upsert",input)).status).toBe(200);
    const count=async()=>Number((await observer.execute<RowDataPacket[]>(
      "SELECT count(*) total FROM work_shift_sla_policies WHERE tenant_id=? AND anomaly_type=?",[orgA,input.anomalyType]))[0][0].total);
    expect(await count()).toBe(1);
    const token=await createLocalSessionToken(orgManager,fixtureHash);
    const session=await verifyLocalSessionToken(token);
    if(!session)throw new Error("Invalid test fixture session");
    await revokeLocalAuthSession(session);
    await expect(operations.upsertSlaPolicy({...input,tenantId:orgA,actorUserId:orgManager,session}))
      .rejects.toMatchObject({code:"UNAUTHORIZED"});
    expect(await count()).toBe(1);
  });
  it("rolls back the pending version and state if the real history insert fails",async()=>{
    const id=await createPending();
    // A disposable-schema CHECK rejects only this fixture's history snapshot, without elevated privileges.
    await observer.query("ALTER TABLE work_shift_pending_history ADD CONSTRAINT ws_ci_reject_history CHECK (CAST(JSON_UNQUOTE(JSON_EXTRACT(before_data, '$.id')) AS UNSIGNED) <> "+id+")");
    try{
      const result=await claim(tokenA,orgA,teamA,id);
      expect(result.status).toBe(500);
      const current=await state(id);
      expect(current.row).toMatchObject({status:"open",version:1});expect(current.history).toHaveLength(0);
    }finally{await observer.query("ALTER TABLE work_shift_pending_history DROP CHECK ws_ci_reject_history");}
    expect((await claim(tokenA,orgA,teamA,id)).status).toBe(200);
    expect((await state(id)).history).toHaveLength(1);
  });
  it("blocks a signed session revoked while an already-authorized mutation waits at the real write boundary",async()=>{
    const token=await createLocalSessionToken(actorA,fixtureHash);
    const identity=await verifyLocalSessionToken(token);
    expect(identity).not.toBeNull();
    if(!identity)throw new Error("fixture token invalid");
    const id=await createPending();
    await observer.beginTransaction();
    let pending:Promise<PromiseSettledResult<unknown>>|undefined;
    try{
      await observer.execute("UPDATE local_auth_sessions SET revoked_at=UTC_TIMESTAMP() WHERE session_hash=?",[hashLocalSessionId(identity.jti)]);
      pending=Promise.allSettled([operations.claim({tenantId:orgA,teamId:teamA,pendingId:id,actorUserId:actorA,expectedVersion:1,session:identity})]).then(x=>x[0]);
      await new Promise(resolve=>setTimeout(resolve,100));
      await observer.commit();
    }catch(error){await observer.rollback();throw error;}
    if(!pending)throw new Error("mutation not attempted");
    const outcome=await pending;
    expect(outcome).toMatchObject({status:"rejected",reason:{code:"UNAUTHORIZED"}});
    expect((await claim(token,orgA,teamA,id)).status).toBe(401);
    const current=await state(id);
    expect(current.row).toMatchObject({status:"open",version:1});expect(current.history).toHaveLength(0);
  });
  it("does not replay a logged-out cookie; revocation is durable and idempotent",async()=>{
    const token=await createLocalSessionToken(actorA2,fixtureHash);
    const identity=await verifyLocalSessionToken(token);
    if(!identity)throw new Error("fixture token invalid");
    await revokeLocalAuthSession(identity);await revokeLocalAuthSession(identity);
    const id=await createPending();
    expect(await claim(token,orgA,teamA,id)).toMatchObject({status:401,code:"UNAUTHORIZED"});
    expect((await state(id)).history).toHaveLength(0);
  });
});
