/** Candidate session identity for the native field interface. No public route.
 * Trusted identity comes from server authentication; no scope supplied by JS.
 * Permission checks are read-only and non-atomic; live mutation RBAC remains
 * a separate release gate. */
import {resolveMobileLabFieldAccess} from "./mobilePrincipalResolver";
import {createMySqlMobileSessionStore} from "./mobileSessionMySqlStore";
import {verifyMobileSession,type MobileSessionStore} from "./mobileSessionService";
export type FieldIdentityDependencies={
  store:MobileSessionStore;
  resolve:typeof resolveMobileLabFieldAccess;
  now:()=>number;
};
function deny():never{throw Error("Identidade móvel não autorizada.");}
export async function readAuthenticatedLabFieldIdentity(handle:string,userId:number,
  organizationId:number,deviceId:string,deps:FieldIdentityDependencies={
    store:createMySqlMobileSessionStore(),resolve:resolveMobileLabFieldAccess,now:Date.now,
  }){
  const first=await deps.resolve(userId,organizationId,deviceId);
  if(first.principal.userId!==userId||first.principal.organizationId!==organizationId||
    first.principal.deviceId!==deviceId)deny();
  const before=deps.now();
  const binding=await verifyMobileSession(deps.store,handle,first.principal,before);
  const current=await deps.resolve(userId,organizationId,deviceId);
  const after=deps.now();
  if(after<before||current.principal.userId!==userId||
    current.principal.organizationId!==organizationId||current.principal.deviceId!==deviceId||
    current.principal.teamId!==binding.teamId)deny();
  const verified=await verifyMobileSession(deps.store,handle,current.principal,after);
  if(verified.issuedAtMs!==binding.issuedAtMs||verified.expiresAtMs!==binding.expiresAtMs)deny();
  return {userId:binding.userId,organizationId:binding.organizationId,teamId:binding.teamId,
    canClose:first.canClose===true&&current.canClose===true,expiresAtMs:binding.expiresAtMs};
}
