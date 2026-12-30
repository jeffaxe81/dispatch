// Disposable CI runner only. Never imported by the application server.
import assert from "node:assert/strict";
import {randomUUID,timingSafeEqual} from "node:crypto";
import express from "express";
import {and,eq} from "drizzle-orm";
import superjson from "superjson";
import {createExpressMiddleware} from "@trpc/server/adapters/express";
import {rootRouter} from "../../server/rootRouter";
import {createContext} from "../../server/_core/context";
import {requireSameOriginTrpcMutation} from "../../server/_core/trpcCsrf";
import {COOKIE_NAME} from "../../shared/const";
import {users,teams,organizations,teamLocations,auditLogs,incidents,incidentAssignments} from "../../drizzle/schema";
import {incidentTenantScopes} from "../../drizzle/tenantScopeSchema";
import {getDb} from "../../server/dbLegacy";
import {createLocalSessionToken,revokeLocalSessionFromRequest} from "../../server/localAuth";
import {registerMobileHomologationRoutes} from "../../server/mobileHomologationRoutes";
import {mobileHomologationEnabled,mobileHomologationLoopback} from "../../server/mobileHomologationGate";
import {mobileDeviceEnrollments} from "../../server/mobileHomologationSchema";
import {mobileSessions} from "../../server/mobileSessionSchema";

const port=18765,base="http://127.0.0.1:"+port;
const capability=process.env.AXE_ANDROID_E2E_CAPABILITY??"";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function main(){
  assert(process.env.CI==="true"&&process.env.NODE_ENV==="test"&&
    process.env.AXE_ANDROID_E2E==="1"&&mobileHomologationEnabled()&&/^[a-f0-9]{64}$/.test(capability),
    "Disposable Android E2E environment required");
  const db=await getDb();assert(db);
  const label="AND"+randomUUID().replaceAll("-","").slice(0,16),pw="synthetic-android-fixture-only";
  const [o]=await db.insert(organizations).values({code:label,name:label});
  const organizationId=o.insertId;
  const [t]=await db.insert(teams).values({code:label,name:label,agency:label,organizationId});
  const teamId=t.insertId;
  const [a]=await db.insert(users).values({openId:label+"agent",operationalRole:"agente",teamId,passwordHash:pw});
  const [b]=await db.insert(users).values({openId:label+"admin",role:"admin",operationalRole:"administrador",passwordHash:pw});
  const userId=a.insertId,adminId=b.insertId;
  // Current GPS authorization requires a single accepted assignment with
  // matching claimedByUserId, responsibleAgentId and explicit organization scope.
  // Seed only the disposable CI fixture; never weaken recordTeamLocation.
  await db.transaction(async tx=>{
    const acceptedAt=new Date();
    const [incident]=await tx.insert(incidents).values({
      code:label+"-gps",category:"Synthetic Android GPS",description:"CI fixture only",
      address:"Synthetic address",latitude:"-27.6000000",longitude:"-48.6000000",
      createdByUserId:adminId,assignedTeamId:teamId,responsibleAgentId:userId,
      ownershipClaimRequired:false,status:"aceita",statusRevision:1,acceptedAt,
    }).$returningId();
    await tx.insert(incidentTenantScopes).values({incidentId:incident.id,organizationId});
    await tx.insert(incidentAssignments).values({
      incidentId:incident.id,teamId,dispatchedByUserId:adminId,claimedByUserId:userId,
      status:"aceita",acceptedAt,
    });
  });
  const agent=await createLocalSessionToken(userId,pw),admin=await createLocalSessionToken(adminId,pw);
  const app=express();
  app.disable("x-powered-by");
  app.use((req,res,next)=>{
    res.setHeader("Cache-Control","no-store");res.setHeader("Connection","close");
    const supplied=Buffer.from(req.get("x-axe-android-lab")??"","utf8"),expected=Buffer.from(capability);
    if(!mobileHomologationLoopback(req.socket.remoteAddress,req.get("host"),req.headers)||
       supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){
      res.status(404).json({error:"Not found"});return;
    }
    next();
  });
  assert(registerMobileHomologationRoutes(app));
  app.use("/api/trpc",requireSameOriginTrpcMutation,createExpressMiddleware({router:rootRouter,createContext}));
  app.post("/fixture-internal/logout",requireSameOriginTrpcMutation,async(req,res)=>{
    await revokeLocalSessionFromRequest(req);res.json({ok:true});
  });
  app.use("/fixture",express.json({limit:"16kb",strict:true}));
  const send=async(path:string,body:unknown,cookie:string,org=organizationId)=>{
    const result=await fetch(base+path,{method:"POST",headers:{"content-type":"application/json",
      "x-axe-android-lab":capability,origin:base,cookie:COOKIE_NAME+"="+cookie,"x-organization-id":String(org)},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    return {status:result.status,body:await result.json()};
  };
  app.get("/fixture/health",(_req,res)=>res.json({ready:true}));
  // This broker performs the browser-only steps with real signed local
  // sessions, never returns cookies, and is not registered in the product.
  const browserSteps:Record<string,{path:string;cookie:string}>={
    begin:{path:"/enroll/begin",cookie:agent},
    confirm:{path:"/enroll/confirm",cookie:agent},
    approve:{path:"/enroll/approve",cookie:admin},
    authorize:{path:"/authorize",cookie:agent},
    revoke:{path:"/enroll/revoke",cookie:admin},
  };
  for(const [step,{path,cookie}] of Object.entries(browserSteps))app.post("/fixture/"+step,async(req,res)=>{
    try{const result=await send("/api/mobile-homologation"+path,req.body,cookie);
      res.status(result.status).json(result.body);
    }catch{res.status(500).json({error:"Fixture failed"});}
  });
  app.post("/fixture/team-active",async(req,res)=>{
    if(typeof req.body?.active!=="boolean"||Object.keys(req.body).length!==1){res.sendStatus(400);return;}
    await db.update(teams).set({active:req.body.active}).where(eq(teams.id,teamId));
    res.json({ok:true});
  });
  // GPS is deliberately the existing cookie-authenticated tRPC path, NOT
  // a new native bearer-token GPS endpoint. Capture data is synthetic.
  app.post("/fixture/gps",async(req,res)=>{
    const {captureId,capturedAt,dropAck,foreignTenant,conflict}=req.body??{};
    if(typeof captureId!=="string"||!uuid.test(captureId)||typeof capturedAt!=="string"||
      !Number.isFinite(Date.parse(capturedAt))||Math.abs(Date.now()-Date.parse(capturedAt))>600000||
      Object.keys(req.body).some(k=>!["captureId","capturedAt","dropAck","foreignTenant","conflict"].includes(k))||
      [dropAck,foreignTenant,conflict].some(v=>v!==undefined&&typeof v!=="boolean")){
      res.sendStatus(400);return;
    }
    try{
      const payload=superjson.serialize({teamId,latitude:conflict?-27.5:-27.6,longitude:-48.6,
        accuracyMeters:10,capturedAt:new Date(capturedAt),captureId});
      const result=await send("/api/trpc/teams.recordLocation",payload,agent,foreignTenant?organizationId+1000000:organizationId);
      if(result.status!==200){res.status(result.status).json({accepted:false});return;}
      assert.deepEqual(superjson.deserialize(result.body.result.data),{success:true,captureId});
      // Deliberately lose a committed ACK so the emulator must resend the
      // identical UUID and timestamp. No database or request details logged.
      if(dropAck){res.destroy();return;}
      res.json({accepted:true,captureId});
    }catch{res.status(500).json({error:"Fixture failed"});}
  });
  app.post("/fixture/logout",async(_req,res)=>{
    const result=await send("/fixture-internal/logout",{},agent);res.status(result.status).json(result.body);
  });
  app.post("/fixture/evidence",async(_req,res)=>{
    const locations=await db.select().from(teamLocations).where(eq(teamLocations.teamId,teamId));
    const audits=await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType,"team"),
      eq(auditLogs.resourceId,teamId),eq(auditLogs.action,"location_received")));
    const enrollments=await db.select().from(mobileDeviceEnrollments).where(eq(mobileDeviceEnrollments.userId,userId));
    const sessions=await db.select().from(mobileSessions).where(eq(mobileSessions.userId,userId));
    res.json({gpsRows:locations.length,gpsAudits:audits.length,approvedDevices:enrollments.filter(x=>x.approvedAtMs!==null).length,
      sessions:sessions.length,activeSessions:sessions.filter(x=>x.revokedAtMs===null&&x.expiresAtMs>Date.now()).length});
  });
  app.use((_req,res)=>res.status(404).json({error:"Not found"}));
  const server=app.listen(port,"127.0.0.1",()=>console.log("ANDROID_CENTRAL_FIXTURE_READY"));
  server.on("error",()=>{console.error("ANDROID_CENTRAL_FIXTURE_LISTEN_FAIL");process.exit(1);});
  // The DB is an ephemeral workflow service container; no external DB or
  // filesystem credentials are accepted. No fixture survives job teardown.
  process.on("SIGTERM",()=>server.close(()=>process.exit(0)));
}
main().catch(()=>{console.error("ANDROID_CENTRAL_FIXTURE_START_FAIL");process.exit(1);});
