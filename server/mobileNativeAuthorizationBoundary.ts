/**
 * Current authorization at the native lab persistence boundary.
 * Lock order: user -> optional browser session -> grants -> team -> org/unit
 * -> device -> code/session -> nonce. The returned closure rechecks time
 * AFTER downstream locks have been acquired. No external DB connection.
 */
import {eq} from "drizzle-orm";
import {users,teams,organizations,organizationalUnits,accessRoles,userRoleAssignments} from "../drizzle/schema";
import {localAuthSessions} from "../drizzle/localAuthSessionsSchema";
import type {getDb} from "./dbLegacy";
import {getLockedMutationPermission,assertLockedMutationTarget,hasBaseSuperAdministratorAccess,hasSuperAdministratorAssignment} from "./accessControl";
import {ENV} from "./_core/env";
import {managedProfileUnavailable} from "./managedProfilePolicy";
import {hashLocalSessionId,sessionRegistryAllows,type LocalSessionIdentity} from "./localAuthSessions";

type Tx=Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0];
type Scope={userId:number;organizationId:number;teamId:number};
function deny():never{throw new Error("Autorização móvel revogada ou fora do escopo.");}
export async function lockNativeSessionAuthorization(tx:Tx,scope:Scope,browserIdentity?:LocalSessionIdentity){
  const user=(await tx.select().from(users).where(eq(users.id,scope.userId)).limit(1).for("update"))[0];
  if(!user?.active||user.operationalRole!=="agente"||user.teamId!==scope.teamId)deny();
  let browserRow:typeof localAuthSessions.$inferSelect|undefined;
  if(browserIdentity){
    if(browserIdentity.userId!==scope.userId)deny();
    browserRow=(await tx.select().from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(browserIdentity.jti))).limit(1).for("update"))[0];
    if(!sessionRegistryAllows(browserIdentity,browserRow))deny();
  }
  const grants=await getLockedMutationPermission(tx,user,"occurrences.transition","incidents.transition");
  const team=(await tx.select().from(teams).where(eq(teams.id,scope.teamId)).limit(1).for("share"))[0];
  if(!team?.active||team.organizationId!==scope.organizationId)deny();
  const organization=(await tx.select({active:organizations.active}).from(organizations)
    .where(eq(organizations.id,scope.organizationId)).limit(1).for("share"))[0];
  if(!organization?.active)deny();
  if(team.organizationalUnitId!==null){
    const unit=(await tx.select({active:organizationalUnits.active,organizationId:organizationalUnits.organizationId})
      .from(organizationalUnits).where(eq(organizationalUnits.id,team.organizationalUnitId)).limit(1).for("share"))[0];
    if(!unit?.active||unit.organizationId!==scope.organizationId)deny();
  }
  return (now=Date.now())=>{
    if(!Number.isSafeInteger(now)||now<=0||
      (browserIdentity&&!sessionRegistryAllows(browserIdentity,browserRow,new Date(now))))deny();
    assertLockedMutationTarget(grants,team,scope.organizationId,now);
  };
}

// Administrative approval can involve two distinct users. Acquire the user
// rows in a deterministic order before acquiring dependent session/grant rows.
export async function lockNativeActorRows(tx:Tx,actorIds:number[]){
  for(const id of [...new Set(actorIds)].sort((a,b)=>a-b)){
    const row=(await tx.select({id:users.id}).from(users).where(eq(users.id,id)).limit(1).for("update"))[0];
    if(!row)deny();
  }
}

// Recheck the administrator's durable browser session, current global role
// and live organization. Revocation must work even when the target is inactive.
export async function lockNativeAdministrativeAuthorization(tx:Tx,userId:number,organizationId:number,identity:LocalSessionIdentity){
  const admin=(await tx.select().from(users).where(eq(users.id,userId)).limit(1).for("update"))[0];
  if(!admin?.active||identity.userId!==userId)deny();
  const session=(await tx.select().from(localAuthSessions)
    .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity.jti))).limit(1).for("update"))[0];
  if(!sessionRegistryAllows(identity,session))deny();
  const grants=await tx.select({roleCode:accessRoles.code,defaultScope:accessRoles.defaultScope,
    organizationId:userRoleAssignments.organizationId,organizationalUnitId:userRoleAssignments.organizationalUnitId,
    teamId:userRoleAssignments.teamId,active:userRoleAssignments.active,roleActive:accessRoles.active,
    expiresAt:userRoleAssignments.expiresAt}).from(userRoleAssignments)
    .innerJoin(accessRoles,eq(userRoleAssignments.roleId,accessRoles.id))
    .where(eq(userRoleAssignments.userId,userId)).for("share");
  const organization=(await tx.select({active:organizations.active}).from(organizations)
    .where(eq(organizations.id,organizationId)).limit(1).for("share"))[0];
  if(!organization?.active)deny();
  return (now=Date.now())=>{
    if(!Number.isSafeInteger(now)||now<=0||!sessionRegistryAllows(identity,session,new Date(now)))deny();
    const current=grants.filter(g=>g.active&&g.roleActive&&(g.expiresAt===null||g.expiresAt.getTime()>now));
    if(managedProfileUnavailable({role:admin.role,openId:admin.openId,ownerOpenId:ENV.ownerOpenId,
      hasAssignmentHistory:grants.length>0,validAssignmentCount:current.length}))deny();
    if(!hasBaseSuperAdministratorAccess(admin,ENV.ownerOpenId)&&!hasSuperAdministratorAssignment(current))deny();
  };
}
