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
import {verifyMobileSession} from "./mobileSessionService";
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
export async function readAuthenticatedLabFieldSnapshot(handle:string,trustedUserId:number,
  organizationId:number,deviceId:string){
  const store=createMySqlMobileSessionStore();
  const principal=await resolveMobileLabPrincipal(trustedUserId,organizationId,deviceId);
  const binding=await verifyMobileSession(store,handle,principal);
  const snapshot=await readCandidateFieldSnapshot(binding);
  const current=await resolveMobileLabPrincipal(trustedUserId,organizationId,deviceId);
  await verifyMobileSession(store,handle,current);
  if(current.teamId!==binding.teamId)deny();
  return snapshot;
}
