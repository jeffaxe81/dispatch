/**
 * F66: candidate read-only field snapshot. One MySQL statement determines
 * rows and counts; no four independently timed HTTP pages. No HTTP route.
 * The caller still needs reviewed authentication and per-operation authorization.
 */
import {and,desc,asc,eq,sql} from "drizzle-orm";
import {incidents,teams,organizations,users} from "../drizzle/schema";
import {incidentTenantScopes} from "../drizzle/tenantScopeSchema";
import {getDb} from "./dbLegacy";
import {resolveMobileLabPrincipal} from "./mobilePrincipalResolver";
import {createMySqlMobileSessionStore} from "./mobileSessionMySqlStore";
import {verifyMobileSession,type MobileSessionStore} from "./mobileSessionService";
import type {NativeSessionBinding} from "./mobileAuthContract";

const PAGE_SIZE=50;
const active=sql`CASE WHEN ${incidents.status} IN ('aceita','em_atendimento','pausada') THEN 1 ELSE 0 END`;
function positive(value:number){return Number.isSafeInteger(value)&&value>0;}
function deny():never{throw Error("Consulta de ocorrências móvel não autorizada.");}

export async function readCandidateFieldSnapshot(binding:Pick<NativeSessionBinding,"userId"|"teamId"|"organizationId">){
  if(!positive(binding.userId)||!positive(binding.teamId)||!positive(binding.organizationId))deny();
  const db=await getDb();if(!db)deny();
  // Scope and current active account/team/organization enforced in the data
  // statement itself. Permission and device/session checks remain in caller.
  const rows=await db.select({
    id:incidents.id, code:incidents.code,status:incidents.status,
    priority:incidents.priority,category:incidents.category,
    address:incidents.address,description:incidents.description,
    assignedTeamId:incidents.assignedTeamId,statusRevision:incidents.statusRevision,
    total:sql<number>`COUNT(*) OVER ()`,
    activeCount:sql<number>`SUM(${active}) OVER ()`,
  }).from(incidents)
    .innerJoin(incidentTenantScopes,eq(incidentTenantScopes.incidentId,incidents.id))
    .innerJoin(teams,eq(teams.id,incidents.assignedTeamId))
    .innerJoin(organizations,eq(organizations.id,teams.organizationId))
    .innerJoin(users,eq(users.teamId,teams.id))
    .where(and(eq(users.id,binding.userId),eq(users.active,true),eq(users.operationalRole,"agente"),
      eq(teams.id,binding.teamId),eq(teams.active,true),eq(organizations.id,binding.organizationId),
      eq(organizations.active,true),eq(incidentTenantScopes.organizationId,binding.organizationId)))
    .orderBy(desc(active),desc(incidents.createdAt),asc(incidents.id)).limit(PAGE_SIZE);
  const total=Number(rows[0]?.total??0);
  const activeCount=Number(rows[0]?.activeCount??0);
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(activeCount)||
    total<0||activeCount<0||activeCount>total||rows.length!==Math.min(total,PAGE_SIZE)||
    rows.some(row=>Number(row.total)!==total||Number(row.activeCount)!==activeCount||
      row.assignedTeamId!==binding.teamId))deny();
  return {rows:rows.map(({total:_total,activeCount:_active,...incident})=>({incident})),total,activeCount};
}

/** Internal authenticated candidate: verify fresh permissions and session
 * before AND after the read. Not atomic with permission revocation, so no
 * operational route may use this until the remaining review is completed.
 * trustedUserId comes from verified server authentication, never HTTP body.
 */
export type LabFieldSnapshotDependencies={
  store:MobileSessionStore;
  resolve:typeof resolveMobileLabPrincipal;
  read:typeof readCandidateFieldSnapshot;
  now:()=>number;
};
export async function readAuthenticatedLabFieldSnapshot(handle:string,trustedUserId:number,
  organizationId:number,deviceId:string,deps:LabFieldSnapshotDependencies={
    store:createMySqlMobileSessionStore(),resolve:resolveMobileLabPrincipal,
    read:readCandidateFieldSnapshot,now:Date.now,
  }){
  const principal=await deps.resolve(trustedUserId,organizationId,deviceId);
  if(principal.userId!==trustedUserId||principal.organizationId!==organizationId||principal.deviceId!==deviceId)deny();
  const before=deps.now();
  const binding=await verifyMobileSession(deps.store,handle,principal,before);
  const snapshot=await deps.read(binding);
  const current=await deps.resolve(trustedUserId,organizationId,deviceId);
  if(current.userId!==trustedUserId||current.organizationId!==organizationId||
    current.deviceId!==deviceId||current.teamId!==binding.teamId)deny();
  const after=deps.now();
  if(after<before)deny();
  const confirmed=await verifyMobileSession(deps.store,handle,current,after);
  // A response must remain bound to the same session issuance, not merely
  // the same user/team. A replaced or prolonged row cannot release old data.
  if(confirmed.issuedAtMs!==binding.issuedAtMs||confirmed.expiresAtMs!==binding.expiresAtMs)deny();
  return snapshot;
}
