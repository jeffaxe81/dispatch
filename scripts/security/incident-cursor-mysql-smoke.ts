/** Central #265: actual tenant router, durable session, isolated MySQL 8.4. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import mysql,{type ResultSetHeader,type PoolConnection} from "mysql2/promise";
import type {Request} from "express";
import {COOKIE_NAME} from "../../shared/const";
import {authenticateLocalRequest,createLocalSessionToken,hashLocalPassword,revokeLocalSessionFromRequest} from "../../server/localAuth";
import {rootRouter} from "../../server/rootRouter";
import type {TrpcContext} from "../../server/_core/context";

function isolatedUrl(){
  const url=process.env.DATABASE_URL??"";
  const parsed=new URL(url);
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||
    process.env.AXE_INCIDENT_CURSOR_LAB_ENABLED!=="true"||
    parsed.protocol!=="mysql:"||parsed.hostname!=="127.0.0.1"||
    parsed.pathname!=="/dispatch_incident_cursor_ci"||parsed.username!=="incident_cursor_ci")
    throw Error("Refusing to write outside isolated incident cursor CI MySQL.");
  return url;
}

let phase="guard";
async function main(){
  const pool=mysql.createPool(isolatedUrl());
  let late:PoolConnection|undefined;
  let lateOpen=false;
  try{
    phase="fixture-organizations";
    const suffix=randomUUID().slice(0,8);
    const insert=async(sql:string,values:(string|number)[])=>{
      const [result]=await pool.execute<ResultSetHeader>(sql,values);
      return result.insertId;
    };
    const org=await insert("INSERT INTO organizations(code,name) VALUES (?,?)",["CUR-"+suffix,"Cursor CI"]);
    const otherOrg=await insert("INSERT INTO organizations(code,name) VALUES (?,?)",["OUT-"+suffix,"Other CI"]);
    phase="fixture-teams";
    const team=await insert("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",["T-"+suffix,"Cursor team","CI",org]);
    const otherTeam=await insert("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",["S-"+suffix,"Other team","CI",org]);
    const crossTeam=await insert("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",["X-"+suffix,"Cross team","CI",otherOrg]);
    phase="fixture-user";
    const hash=await hashLocalPassword("synthetic-only-"+randomUUID());
    const userId=await insert("INSERT INTO users(openId,username,password_hash,role,operational_role) VALUES (?,?,?,'admin','administrador')",["local:cursor-"+suffix,"cursor_"+suffix,hash]);
    phase="session";
    const token=await createLocalSessionToken(userId,hash);
    const req={headers:{cookie:COOKIE_NAME+"="+token,"x-organization-id":String(org)}} as Request;
    const current=await authenticateLocalRequest(req);
    assert.ok(current);
    const caller=(request:Request)=>rootRouter.createCaller({user:current,req:request,res:{} as TrpcContext["res"]});
    const client=caller(req);
    const makeIncident=async(index:number,created:string,tenant:number,assignedTeam:number,connection?:PoolConnection)=>{
      const sql="INSERT INTO incidents(code,category,description,address,latitude,longitude,created_by_user_id,assigned_team_id,created_at) VALUES (?,?,?,?,0,0,?,?,?)";
      const params=["CUR-"+suffix+"-"+index,"Synthetic","Synthetic","Synthetic",userId,assignedTeam,created];
      const [result]=await (connection??pool).execute<ResultSetHeader>(sql,params);
      await (connection??pool).execute("INSERT INTO incident_tenant_scopes(incident_id,organization_id) VALUES (?,?)",[result.insertId,tenant]);
      return result.insertId;
    };
    phase="initial-incidents";
    const original:number[]=[];
    for(let i=0;i<50;i++){
      // Equal timestamps deliberately exercise the existing ID tie-break.
      original.push(await makeIncident(i,"2026-01-01 00:"+String(Math.floor(i/2)).padStart(2,"0")+":00",org,team));
    }
    await makeIncident(1000,"2026-01-02 00:00:00",org,otherTeam);
    await makeIncident(1001,"2026-01-02 00:00:00",otherOrg,crossTeam);
    const expected:number[]=[];
    for(let i=48;i>=0;i-=2)expected.push(original[i],original[i+1]);
    const input={page:1,pageSize:25,teamId:team,sortOrder:"newest" as const};
    // A lower ID allocated before the initial SELECT but committed later must
    // not enter the frozen membership either.
    phase="delayed-commit";
    late=await pool.getConnection();await late.beginTransaction();lateOpen=true;
    await makeIncident(1002,"2026-01-02 00:00:00",org,team,late);
    phase="disabled-gate";
    process.env.AXE_INCIDENT_CURSOR_LAB_ENABLED="false";
    await assert.rejects(client.incidents.list({...input,cursor:null}),{code:"FORBIDDEN"});
    process.env.AXE_INCIDENT_CURSOR_LAB_ENABLED="true";
    phase="first-page";
    const first=await client.incidents.list({...input,cursor:null});
    assert.deepEqual(first.rows.map(r=>r.incident.id),expected.slice(0,25));
    assert.equal(first.total,50);
    assert.ok("nextCursor" in first&&typeof first.nextCursor==="string");
    const next=first.nextCursor;
    await late.commit();lateOpen=false;late.release();late=undefined;
    // 105 insertions on independent connections, including newer dates.
    phase="concurrent-inserts";
    await Promise.all(Array.from({length:105},(_,i)=>makeIncident(2000+i,"2026-01-03 00:00:00",org,team)));
    phase="second-page";
    const second=await client.incidents.list({...input,cursor:next});
    assert.deepEqual(second.rows.map(r=>r.incident.id),expected.slice(25));
    assert.equal(second.total,50);
    assert.ok("nextCursor" in second&&second.nextCursor===null);
    assert.equal(new Set([...first.rows,...second.rows].map(r=>r.incident.id)).size,50);
    phase="scope-denials";
    await assert.rejects(client.incidents.list({...input,cursor:next,search:"Synthetic"}),{code:"CONFLICT"});
    await assert.rejects(client.incidents.list({...input,cursor:next,teamId:otherTeam}),{code:"CONFLICT"});
    const crossReq={headers:{...req.headers,"x-organization-id":String(otherOrg)}} as Request;
    await assert.rejects(caller(crossReq).incidents.list({...input,cursor:next,teamId:crossTeam}),{code:"CONFLICT"});
    phase="legacy";
    const legacy=await client.incidents.list({...input,page:2});
    assert.ok(!("nextCursor" in legacy),"legacy contract must stay unchanged");
    assert.equal(legacy.total,156);
    // A row that left the current authorized filter invalidates the old page.
    phase="changed-membership";
    await pool.execute("UPDATE incidents SET assigned_team_id=? WHERE id=?",[otherTeam,expected[25]]);
    await assert.rejects(client.incidents.list({...input,cursor:next}),{code:"CONFLICT"});
    phase="revocation";
    await revokeLocalSessionFromRequest(req);
    await assert.rejects(client.incidents.list({...input,cursor:next}),{code:"UNAUTHORIZED"});
    process.stdout.write("PASS: MySQL 8.4 actual incidents.list; 106 new rows including delayed commit, 50 frozen rows, tenant/team/filter/session isolation, unchanged legacy contract.\n");
  }finally{
    if(late){if(lateOpen)await late.rollback().catch(()=>{});late.release();}
    await pool.end();
  }
}
void main().then(()=>process.stdout.write("Incident cursor MySQL smoke completed.\n",()=>process.exit(0)),error=>{
  // Never print session tokens, query arguments, incident data or credentials.
  const safeCode=(value:unknown)=>typeof value==="string"&&/^[A-Z0-9_]{1,80}$/.test(value)?value:"unknown";
  const details=error as {code?:unknown;cause?:{code?:unknown}}|null;
  process.stderr.write("Incident cursor MySQL smoke failed: phase="+phase+
    " code="+safeCode(details?.code)+" cause="+safeCode(details?.cause?.code)+" name="+
    (error instanceof Error?error.name:"UnknownError")+"\n");
  process.exit(1);
});
