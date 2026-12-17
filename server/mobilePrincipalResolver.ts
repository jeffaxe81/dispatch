/**
 * F43: candidate server-side resolution of the mobile principal.
 * No route is registered. The caller must supply an authenticated identity
 * from a trusted authorization flow, not an ID asserted by an HTTP client.
 * Separate DB reads are not an atomic authorization+write transaction.
 */
import {eq} from "drizzle-orm";
import {users,type User} from "../drizzle/schema";
import {getDb} from "./dbLegacy";
import {assertOwnTeam} from "./authorization";
import {assertTeamScope} from "./accessControl";
import {assertTeamTenant,listAuthorizedTenants} from "./tenantOperational";
import {hashMobileDeviceIdentifier} from "./mobileDeviceRegistry";
import type {NativeAccessRequest} from "./mobileAuthContract";

type Identity = Pick<User,"id"|"openId"|"role"|"operationalRole"|"teamId"|"active">;
export type MobilePrincipalDependencies = {
  readUser(id:number):Promise<Identity|undefined>;
  authorizedTenants(user:Identity):Promise<readonly {id:number}[]>;
  teamTenant(organizationId:number,teamId:number):Promise<unknown>;
  teamPermission(user:Identity,teamId:number,permission:string,organizationId:number):Promise<void>;
};
const live:MobilePrincipalDependencies = {
  async readUser(id){
    const db=await getDb();if(!db)throw Error("Banco indisponível.");
    return (await db.select({id:users.id,openId:users.openId,role:users.role,
      operationalRole:users.operationalRole,teamId:users.teamId,active:users.active})
      .from(users).where(eq(users.id,id)).limit(1))[0];
  },
  authorizedTenants:listAuthorizedTenants,
  teamTenant:assertTeamTenant,
  teamPermission:assertTeamScope,
};
function positive(id:unknown):id is number {return typeof id==="number"&&Number.isSafeInteger(id)&&id>0;}
function deny():never {throw Error("Identidade operacional móvel não autorizada.");}

export async function resolveMobileLabPrincipal(
  trustedUserId:number,organizationId:number,deviceId:string,
  deps:MobilePrincipalDependencies=live,
):Promise<NativeAccessRequest>{
  if(!positive(trustedUserId)||!positive(organizationId))deny();
  hashMobileDeviceIdentifier(deviceId);
  const user=await deps.readUser(trustedUserId);
  if(!user||user.id!==trustedUserId||user.active!==true||
    user.operationalRole!=="agente"||!positive(user.teamId))deny();
  const teamId=user.teamId;
  assertOwnTeam(user,teamId);
  const tenants=await deps.authorizedTenants(user);
  if(!tenants.some(tenant=>tenant.id===organizationId))deny();
  await deps.teamTenant(organizationId,teamId);
  await deps.teamPermission(user,teamId,"occurrences.view",organizationId);
  return {userId:user.id,organizationId,teamId,deviceId,userActive:true,role:"agente",
    serverAuthorizesOrganization:true,serverAuthorizesTeam:true};
}

/** Independently derive field permissions from the current server identity.
 * No permissions inferred from incident contents or the client. */
export async function resolveMobileLabFieldAccess(
  trustedUserId:number,organizationId:number,deviceId:string,
  deps:MobilePrincipalDependencies=live,
){
  const principal=await resolveMobileLabPrincipal(trustedUserId,organizationId,deviceId,deps);
  const user=await deps.readUser(trustedUserId);
  if(!user||user.id!==principal.userId||user.active!==true||
    user.operationalRole!=="agente"||user.teamId!==principal.teamId)deny();
  await deps.teamPermission(user,principal.teamId,"occurrences.transition",organizationId);
  let canClose=false;
  try{
    await deps.teamPermission(user,principal.teamId,"occurrences.close",organizationId);
    canClose=true;
  }catch{/* Optional permission fails closed. */}
  return {principal,canClose};
}
