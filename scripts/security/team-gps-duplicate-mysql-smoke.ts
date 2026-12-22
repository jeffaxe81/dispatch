/** Regression for Central #266 PWA history. Isolated MySQL only. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import mysql,{type RowDataPacket,type ResultSetHeader} from "mysql2/promise";
import type {Request} from "express";
import {COOKIE_NAME} from "../../shared/const";
import {authenticateLocalRequest,createLocalSessionToken,hashLocalPassword,revokeLocalSessionFromRequest} from "../../server/localAuth";
import {rootRouter} from "../../server/rootRouter";
import type {TrpcContext} from "../../server/_core/context";

let phase="guard";
function isolatedUrl(){
  const url=process.env.DATABASE_URL??"";
  const parsed=new URL(url);
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||
    parsed.protocol!=="mysql:"||parsed.hostname!=="127.0.0.1"||
    parsed.pathname!=="/dispatch_team_gps_ci"||parsed.username!=="team_gps_ci")
    throw Error("Refusing writes outside isolated Central CI MySQL.");
  return url;
}
async function main(){
  const pool=mysql.createPool(isolatedUrl());
  try{
    const suffix=randomUUID().slice(0,8);
    const insert=async(sql:string,values:(string|number)[])=>{
      const [result]=await pool.execute<ResultSetHeader>(sql,values);
      return result.insertId;
    };
    phase="fixture";
    const org=await insert("INSERT INTO organizations(code,name) VALUES (?,?)",["GPS-"+suffix,"GPS CI"]);
    const other=await insert("INSERT INTO organizations(code,name) VALUES (?,?)",["OUTGPS-"+suffix,"Other GPS CI"]);
    const team=await insert("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",["G-"+suffix,"GPS team","CI",org]);
    const foreign=await insert("INSERT INTO teams(code,name,agency,organization_id) VALUES (?,?,?,?)",["F-"+suffix,"Foreign GPS team","CI",other]);
    const hash=await hashLocalPassword("synthetic-only-"+randomUUID());
    const userId=await insert("INSERT INTO users(openId,username,password_hash,role,operational_role,teamId) VALUES (?,?,?,'user','agente',?)",["local:gps-"+suffix,"gps_"+suffix,hash,team]);
    const token=await createLocalSessionToken(userId,hash);
    const req={headers:{cookie:COOKIE_NAME+"="+token,"x-organization-id":String(org)}} as Request;
    const user=await authenticateLocalRequest(req);assert.ok(user);
    const caller=rootRouter.createCaller({req,res:{} as TrpcContext["res"],user});
    const now=Math.floor(Date.now()/1000)*1000-10_000;
    const fix={teamId:team,latitude:0,longitude:0,accuracyMeters:10,capturedAt:new Date(now+123)};
    async function counts(){
      const [rows]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM team_locations WHERE team_id=?",[team]);
      const [audit]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE resource_type='team' AND resource_id=? AND action='location_received'",[team]);
      const [latest]=await pool.execute<RowDataPacket[]>("SELECT UNIX_TIMESTAMP(last_location_at) AS ts FROM teams WHERE id=?",[team]);
      return [Number(rows[0].n),Number(audit[0].n),Number(latest[0].ts)*1000];
    }
    phase="concurrent-replay";
    // Multiple simultaneous identical requests must persist one fix and one audit.
    const same=await Promise.all(Array.from({length:8},()=>caller.teams.recordLocation(fix)));
    assert.ok(same.every(row=>row.success));
    assert.deepEqual(await counts(),[1,1,now]);
    phase="same-second";
    assert.deepEqual(await caller.teams.recordLocation({...fix,capturedAt:new Date(now+900)}),{success:true});
    assert.deepEqual(await counts(),[1,1,now]);
    await assert.rejects(caller.teams.recordLocation({...fix,latitude:1,capturedAt:new Date(now+900)}),{code:"CONFLICT"});
    phase="older-and-newer";
    await assert.rejects(caller.teams.recordLocation({...fix,capturedAt:new Date(now-1000)}),{code:"CONFLICT"});
    assert.deepEqual(await caller.teams.recordLocation({...fix,capturedAt:new Date(now+1000)}),{success:true});
    // An old, previously recorded exact replay has an idempotent response.
    assert.deepEqual(await caller.teams.recordLocation(fix),{success:true});
    assert.deepEqual(await counts(),[2,2,now+1000]);
    phase="cross-tenant";
    await assert.rejects(caller.teams.recordLocation({...fix,teamId:foreign}),{code:"FORBIDDEN"});
    await revokeLocalSessionFromRequest(req);
    // A real fresh HTTP context after logout no longer has a user.
    const loggedOut=rootRouter.createCaller({req,res:{} as TrpcContext["res"],user:await authenticateLocalRequest(req)});
    await assert.rejects(loggedOut.teams.recordLocation({...fix,capturedAt:new Date(now+2000)}),{code:"UNAUTHORIZED"});
    assert.deepEqual(await counts(),[2,2,now+1000]);
  }finally{await pool.end();}
}
void main().then(()=>process.stdout.write("PASS: Central #266 MySQL concurrent PWA replays, same-second precision, monotonic watermark, cross-tenant denial and revoked session.\n",()=>process.exit(0)),error=>{
  const code=(error as {code?:unknown}|null)?.code;
  process.stderr.write("Central #266 MySQL smoke failed: phase="+phase+" code="+
    (typeof code==="string"&&/^[A-Z0-9_]{1,80}$/.test(code)?code:"unknown")+"\n");
  process.exit(1);
});
