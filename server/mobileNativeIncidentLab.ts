/** Native field commands for the disposable MySQL CI only.
 * No public route; synthetic server principal, never client identity.
 * Live permissions, device proof per request and review remain release gates.
 */
import {createHash} from "node:crypto";
import {and,eq,desc,sql} from "drizzle-orm";
import {users,teams,organizations,incidents,incidentAssignments,incidentEvents,auditLogs} from "../drizzle/schema";
import {incidentTenantScopes} from "../drizzle/tenantScopeSchema";
import {getDb} from "./dbLegacy";
import {mobileRegisteredDevices} from "./mobileDeviceRegistrySchema";
import {mobileSessions} from "./mobileSessionSchema";
import {assertRegisteredMobileDevice,hashMobileDeviceIdentifier} from "./mobileDeviceRegistry";
import {validateNativeSessionScope,type NativeAccessRequest} from "./mobileAuthContract";
import {MOBILE_SESSION_TTL_MS} from "./mobileSessionService";
import {assertExpectedIncidentStatusRevision,assertCurrentIncidentTransition} from "./incidentTransitionConcurrency";
import {assertRequiredIncidentClosureForms} from "./forms/incidentClosureFormGate";
import type {IncidentStatus} from "../shared/operations";
function deny():never{throw Error("Comando móvel não autorizado.");}
export async function executeNativeLabIncidentCommand(handle:string,principal:NativeAccessRequest,raw:unknown,now:number){
  const url=new URL(process.env.DATABASE_URL??"mysql://invalid.invalid");
  if(process.env.CI!=="true"||process.env.NODE_ENV!=="test"||
    process.env.MOBILE_AUTH_MYSQL_SMOKE!=="1"||url.protocol!=="mysql:"||
    !["127.0.0.1","localhost","[::1]"].includes(url.hostname)||
    url.pathname!=="/dispatch_mobile_auth_ci"||url.username!=="mobile_auth_ci")deny();
  if(typeof handle!=="string"||handle.length!==43||/[^A-Za-z0-9_-]/.test(handle)||
    Buffer.from(handle,"base64url").toString("base64url")!==handle||
    !Number.isSafeInteger(now)||now<=0)deny();
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||
    Object.keys(raw).sort().join(",")!=="action,incidentId,note,revision")deny();
  const {action,incidentId,note,revision}=raw as Record<string,unknown>;
  if(typeof incidentId!=="number"||!Number.isSafeInteger(incidentId)||incidentId<=0||incidentId>2147483647||
    // Native Java uses signed 32-bit identifiers; reserve one revision for the ACK.
    typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<=0||revision>=2147483647||
    typeof note!=="string"||note.length>1000||note!==note.trim()||
    typeof action!=="string"||!["accept","decline","start","pause","resume","close"].includes(action))deny();
  if(action!=="accept"&&action!=="decline"&&note.length<3)deny();
  const deviceHash=hashMobileDeviceIdentifier(principal.deviceId);
  const sessionHash=createHash("sha256").update(handle,"ascii").digest("hex");
  const db=await getDb();if(!db)deny();
  return db.transaction(async tx=>{
    const device=(await tx.select().from(mobileRegisteredDevices)
      .where(eq(mobileRegisteredDevices.deviceHash,deviceHash)).limit(1).for("update"))[0];
    const session=(await tx.select().from(mobileSessions)
      .where(eq(mobileSessions.sessionHash,sessionHash)).limit(1).for("update"))[0];
    if(!session||session.deviceHash!==deviceHash||session.revokedAtMs!==null||
      session.expiresAtMs-session.issuedAtMs!==MOBILE_SESSION_TTL_MS)deny();
    assertRegisteredMobileDevice(device,{deviceHash,userId:principal.userId,
      organizationId:principal.organizationId,teamId:principal.teamId,issuedAtMs:session.issuedAtMs});
    validateNativeSessionScope({userId:session.userId,organizationId:session.organizationId,
      teamId:session.teamId,deviceId:principal.deviceId,issuedAtMs:session.issuedAtMs,
      expiresAtMs:session.expiresAtMs},principal,now);
    const team=(await tx.select().from(teams).where(and(eq(teams.id,session.teamId),
      eq(teams.organizationId,session.organizationId),eq(teams.active,true))).limit(1).for("update"))[0];
    const org=(await tx.select({id:organizations.id}).from(organizations)
      .where(and(eq(organizations.id,session.organizationId),eq(organizations.active,true))).limit(1).for("update"))[0];
    const user=(await tx.select({id:users.id}).from(users).where(and(eq(users.id,session.userId),
      eq(users.teamId,session.teamId),eq(users.active,true),eq(users.operationalRole,"agente"))).limit(1).for("update"))[0];
    if(!team||!org||!user)deny();
    const before=(await tx.select().from(incidents).where(and(eq(incidents.id,incidentId),
      eq(incidents.assignedTeamId,session.teamId))).limit(1).for("update"))[0];
    if(!before)deny();
    const scope=(await tx.select().from(incidentTenantScopes).where(and(
      eq(incidentTenantScopes.incidentId,incidentId),eq(incidentTenantScopes.organizationId,session.organizationId)))
      .limit(1).for("update"))[0];
    if(!scope)deny();
    assertExpectedIncidentStatusRevision(before.statusRevision,revision);
    const time=new Date(now);
    let next:IncidentStatus;
    let event="status_changed";
    const patch:Partial<typeof incidents.$inferInsert>={updatedAt:time};
    if(action==="accept"||action==="decline"){
      if(before.status!=="despachada")deny();
      const assignment=(await tx.select().from(incidentAssignments).where(and(
        eq(incidentAssignments.incidentId,incidentId),eq(incidentAssignments.teamId,session.teamId)))
        .orderBy(desc(incidentAssignments.id)).limit(1).for("update"))[0];
      if(!assignment||assignment.status!=="pendente")deny();
      const accepted=action==="accept";
      next=accepted?"aceita":"aguardando_despacho";
      event=accepted?"dispatch_accepted":"dispatch_declined";
      await tx.update(incidentAssignments).set({status:accepted?"aceita":"recusada",
        acceptedAt:accepted?time:null,declinedAt:accepted?null:time,responseNote:note||null})
        .where(eq(incidentAssignments.id,assignment.id));
      patch.acceptedAt=accepted?time:null;
      if(!accepted){patch.assignedTeamId=null;patch.assignedVehicleId=null;}
      await tx.update(teams).set({status:accepted?"em_deslocamento":"disponivel"}).where(eq(teams.id,session.teamId));
      await tx.insert(auditLogs).values({resourceType:"assignment",resourceId:assignment.id,
        action:accepted?"accept":"decline",actorUserId:session.userId,beforeData:{status:"pendente"},
        afterData:{status:accepted?"aceita":"recusada",responseNote:note||null}});
    }else{
      const expected=action==="start"?"aceita":action==="resume"?"pausada":"em_atendimento";
      next=action==="pause"?"pausada":action==="close"?"concluida":"em_atendimento";
      assertCurrentIncidentTransition(before.status,next,expected);
      if(action==="start")patch.startedAt=time;
      if(action==="close"){
        await assertRequiredIncidentClosureForms(tx,before.id,before.category);
        patch.completedAt=time;patch.closedByUserId=session.userId;patch.closeSummary=note;
      }
    }
    await tx.update(incidents).set({...patch,status:next,statusRevision:sql`${incidents.statusRevision} + 1`})
      .where(eq(incidents.id,incidentId));
    await tx.insert(incidentEvents).values({incidentId,actorUserId:session.userId,teamId:session.teamId,
      eventType:event,previousStatus:before.status,nextStatus:next,message:note||event});
    await tx.insert(auditLogs).values({resourceType:"incident",resourceId:incidentId,
      action:event,actorUserId:session.userId,beforeData:{status:before.status,revision},
      afterData:{status:next,revision:revision+1}});
    return {incidentId,status:next,statusRevision:revision+1};
  });
}
