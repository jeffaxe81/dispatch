import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import type { RowDataPacket } from "mysql2/promise";
import { createM15HomologationPool } from "../../server/assetInventoryMysqlHomologation";
import { registerDispatchOutboxIngress, DISPATCH_OUTBOX_ROUTE } from "../../server/assetInventoryOutboxIngress";

const motorDir=resolve(process.env.AXE_MOTOR_CHECKOUT ?? "");
const pgUrl=new URL(process.env.INVENTORY_SMOKE_DATABASE_URL ?? "");
const mysqlUrl=process.env.DISPATCH_M15_HOMOLOGATION_MYSQL_URL ?? "";
const mysqlAddress=new URL(mysqlUrl);
if (process.env.NODE_ENV!=="test" || process.env.AXE_OUTBOX_E2E!=="true" || !process.env.AXE_MOTOR_CHECKOUT ||
    !["postgres:","postgresql:"].includes(pgUrl.protocol) || pgUrl.hostname!=="127.0.0.1" ||
    pgUrl.pathname!=="/asset_inventory_test" || pgUrl.search || pgUrl.hash || mysqlAddress.hostname!=="127.0.0.1")
  throw new Error("Requires explicitly opted-in disposable loopback PostgreSQL and MySQL");
const {Pool}=createRequire(resolve(motorDir,"package.json"))("pg") as typeof import("pg");
const {AssetService,PostgresAssetRepository,PostgresOutboxStore,OutboxWorker,DispatchOutboxPublisher}=await import(pathToFileURL(resolve(motorDir,"dist/index.js")).href);
const schema="outbox_e2e_"+randomUUID().replaceAll("-","");
const scoped=new URL(pgUrl);
scoped.searchParams.set("options","-c search_path="+schema);
const admin=new Pool({connectionString:pgUrl.href,connectionTimeoutMillis:3000});
const postgres=new Pool({connectionString:scoped.href,connectionTimeoutMillis:3000});
const mysql=createM15HomologationPool(mysqlUrl);
const tokenA=randomBytes(32).toString("base64url"), tokenB=randomBytes(32).toString("base64url");
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const credentialsJson=JSON.stringify([{tenantId:"22",tokenSha256:digest(tokenA)},{tenantId:"23",tokenSha256:digest(tokenB)}]);
const key=(tenant:string,id:string)=>createHash("sha256").update(JSON.stringify([tenant,id])).digest();
let active:{server:Server;close:()=>Promise<void>;url:string}|undefined;
let loseAck=true;
const acks:{eventId:string;bodySha256:string;status:string}[]=[];
let assertions=0;
function pass(label:string){assertions++; console.log("PASS "+label);}
async function receiver(){
  const app=express();
  // Lose only the first durable HTTP response, after real MySQL COMMIT.
  app.use(DISPATCH_OUTBOX_ROUTE,(_req,res,next)=>{
    const original=res.json.bind(res);
    res.json=(body:any)=>{
      if(res.statusCode===200 && body?.receipt==="durable"){
        acks.push({eventId:body.eventId,bodySha256:body.bodySha256,status:body.status});
        if(loseAck){loseAck=false;res.destroy();return res;}
      }
      return original(body);
    };
    next();
  });
  const ingress=registerDispatchOutboxIngress(app,{enabled:true,isProduction:false,legacyEnabled:false,credentialsJson,mysqlUrl});
  assert.ok(ingress);
  const server=createServer(app);
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const addr=server.address();assert.ok(addr && typeof addr!=="string");
  return {server,close:async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await ingress.close();},url:"http://127.0.0.1:"+addr.port};
}
async function pgRows(tenant:string){return (await postgres.query("SELECT event_id,asset_version,published_at FROM asset_event_outbox WHERE tenant_id=$1 ORDER BY asset_version",[tenant])).rows;}
async function mysqlRows(sql:string,params:unknown[]=[]){return (await mysql.execute<RowDataPacket[]>(sql,params))[0];}
async function receipt(tenant:string,eventId:string){return (await mysqlRows("SELECT result FROM dispatch_m15_event_receipt WHERE event_key=?",[key(tenant,eventId)]))[0];}
async function expireRetry(tenant:string){await postgres.query("UPDATE asset_event_outbox_delivery d SET next_attempt_at=clock_timestamp()-interval '1 second' FROM asset_event_outbox o WHERE d.outbox_id=o.id AND o.tenant_id=$1 AND d.next_attempt_at IS NOT NULL",[tenant]);}
async function worker(tenant:string,token:string){assert.ok(active);return new OutboxWorker(new PostgresOutboxStore(postgres),new DispatchOutboxPublisher({baseUrl:active.url,tenantId:tenant,token}),{tenantId:tenant,baseRetryMs:60_000});}
let schemaCreated=false;
try{
  await admin.query('CREATE SCHEMA "'+schema+'"');schemaCreated=true;
  assert.equal((await postgres.query("SELECT current_schema() AS name")).rows[0].name,schema);
  for(const file of (await readdir(resolve(motorDir,"drizzle"))).filter(x=>/^\d{4}_.+\.sql$/.test(x)).sort())
    await postgres.query(await readFile(resolve(motorDir,"drizzle",file),"utf8"));
  const version=String((await mysqlRows("SELECT VERSION() AS value"))[0].value);assert.match(version,/^8\.4\./);
  assert.equal(Number((await mysqlRows("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()"))[0].n),0);
  const ddl=(await readFile("docs/releases/sql/dispatch-m15-homologation.sql","utf8")).split("\n").filter(x=>!x.trim().startsWith("--")).join("\n");
  for(const statement of ddl.split(";").map(x=>x.trim()).filter(Boolean))await mysql.query(statement);
  pass("fresh PostgreSQL namespace and dedicated MySQL 8.4 InnoDB schema");

  const service=new AssetService(new PostgresAssetRepository(postgres));
  const context=(tenantId:string)=>({tenantId,userId:"outbox-fixture",permissions:["assets:read","assets:write"],correlationId:"corr-outbox-e2e"});
  const asset={code:"E2E-1",name:"Synthetic asset",assetType:"sensor",status:"active",technicalData:{}};
  const first=await service.create(context("22"),asset);
  await service.update(context("22"),first.id,{expectedVersion:1,status:"maintenance"});
  await service.create(context("23"),asset);
  const events=await pgRows("22"), eventB=(await pgRows("23"))[0];
  assert.equal(events.length,2);assert.ok(events.every(x=>x.published_at===null));assert.equal(eventB.published_at,null);
  active=await receiver();
  const wa=await worker("22",tokenA);
  assert.equal(await wa.runOnce(),"retry_scheduled");
  assert.equal((await pgRows("22"))[0].published_at,null);
  assert.equal((await receipt("22",events[0].event_id)).result,"processed");
  assert.equal(await receipt("22",events[1].event_id),undefined);
  assert.equal(await wa.runOnce(),"idle"); // next version blocked until first ACK
  pass("COMMIT real then HTTP response lost: durable receipt, no Motor ACK, order preserved");

  await active.close();active=await receiver();
  await expireRetry("22");
  const restarted=await worker("22",tokenA);
  assert.equal(await restarted.runOnce(),"published");
  assert.equal(acks[0].eventId,acks[1].eventId);assert.equal(acks[0].bodySha256,acks[1].bodySha256);
  assert.equal(acks[1].status,"duplicate");
  assert.ok((await pgRows("22"))[0].published_at);
  assert.equal((await pgRows("22"))[1].published_at,null);
  assert.equal(await restarted.runOnce(),"published");
  assert.equal(await restarted.runOnce(),"idle");
  assert.ok((await pgRows("22")).every(x=>x.published_at));
  assert.equal((await mysqlRows("SELECT asset_version FROM dispatch_m15_projection WHERE asset_key=?",[key("22",first.id)]))[0].asset_version,2);
  const audit=await mysqlRows("SELECT JSON_UNQUOTE(JSON_EXTRACT(entry_json,'$.result')) AS result FROM dispatch_m15_delivery_audit WHERE event_key=?",[key("22",events[0].event_id)]);
  assert.deepEqual(audit.map(x=>x.result).sort(),["duplicate","processed"]);
  pass("restart, identical event and hash replay, durable duplicate ACK, v2 processed once");

  assert.equal(await receipt("23",eventB.event_id),undefined);
  const bad=await worker("23",tokenA);
  assert.equal(await bad.runOnce(),"retry_scheduled");
  assert.equal(await receipt("23",eventB.event_id),undefined);
  assert.equal((await pgRows("23"))[0].published_at,null);
  await expireRetry("23");
  assert.equal(await (await worker("23",tokenB)).runOnce(),"published");
  assert.ok((await pgRows("23"))[0].published_at);
  assert.equal((await receipt("23",eventB.event_id)).result,"processed");
  assert.equal(Number((await mysqlRows("SELECT COUNT(*) AS n FROM dispatch_m15_event_receipt"))[0].n),3);
  assert.equal(Number((await mysqlRows("SELECT COUNT(*) AS n FROM dispatch_m15_projection"))[0].n),2);
  pass("cross-tenant token rejected before receipt or projection; correct credential independently ACKs");
  // Reuse a committed ID with divergent contents, with a correctly scoped credential.
  const row=(await postgres.query("SELECT * FROM asset_event_outbox WHERE event_id=$1",[events[0].event_id])).rows[0];
  const divergent={eventId:row.event_id,eventType:row.event_type,eventVersion:row.event_version,tenantId:row.tenant_id,assetId:row.asset_id,
    assetVersion:row.asset_version,correlationId:row.correlation_id,occurredAt:row.occurred_at.toISOString(),payload:{...row.payload,status:"different"}};
  const response=await fetch(active.url+DISPATCH_OUTBOX_ROUTE,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+tokenA},body:JSON.stringify(divergent)});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{code:"asset_event.conflict"});
  assert.equal((await mysqlRows("SELECT asset_version FROM dispatch_m15_projection WHERE asset_key=?",[key("22",first.id)]))[0].asset_version,2);
  pass("divergent replay produces no ACK or projection change");
  console.log("OUTBOX_E2E_PASS "+assertions+"/5");
}finally{
  if(active)await active.close();
  await Promise.all([postgres.end(),mysql.end()]);
  if(schemaCreated)await admin.query('DROP SCHEMA "'+schema+'" CASCADE');
  await admin.end();
}
