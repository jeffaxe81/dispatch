/**
 * Current authorization at the native lab persistence boundary.
 * Lock order: user -> optional browser session -> grants -> team -> org/unit
 * -> device -> code/session -> nonce. The returned closure rechecks time
 * AFTER downstream locks have been acquired. No external DB connection.
 */
import {eq} from "drizzle-orm";
import {users,teams,organizations,organizationalUnits} from "../drizzle/schema";
import {localAuthSessions} from "../drizzle/localAuthSessionsSchema";
import type {getDb} from "./dbLegacy";
import {getLockedMutationPermission,assertLockedMutationTarget} from "./accessControl";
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
