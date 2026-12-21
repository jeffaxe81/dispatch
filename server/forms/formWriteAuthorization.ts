import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { formSubmissions } from "../../drizzle/formsSchema";
import { incidents, incidentAssignments, organizations, organizationalUnits, teams, users, type User } from "../../drizzle/schema";
import { incidentTenantScopes } from "../../drizzle/tenantScopeSchema";
import { localAuthSessions } from "../../drizzle/localAuthSessionsSchema";
import { getLockedMutationPermission, assertLockedMutationTarget, hasBaseSuperAdministratorAccess, evaluateTeamScope, type LockedMutationPermissionScope } from "../accessControl";
import { isCanonicalGlobalScope } from "../accessPolicies";
import { ENV } from "../_core/env";
import { assertCanReadIncident } from "../authorization";
import { assertOperationalSessionAtWriteBoundary, hashLocalSessionId, type LocalSessionIdentity } from "../localAuthSessions";
import type { getDb } from "../db";
import type { FormPermission } from "./formAccess";

export type FormDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type FormTx = Parameters<Parameters<FormDb["transaction"]>[0]>[0];
export type FormWriteMethod = "createDraft"|"updateDraft"|"createNewVersion"|"publishFormVersion"|"disableForm"|"bindForm"|"startSubmission"|"submitForm"|"correctSubmission"|"reviewSubmission"|"uploadAttachment";
export type FormReadMethod = "readCatalog" | "readIncident";
export type FormAuthorizationMethod = FormWriteMethod | FormReadMethod;
const permissions: Record<Exclude<FormAuthorizationMethod,"readIncident">, FormPermission> = {
  createDraft:"forms.create", updateDraft:"forms.edit", createNewVersion:"forms.edit",
  publishFormVersion:"forms.publish", disableForm:"forms.disable", bindForm:"forms.manage",
  startSubmission:"forms.fill", submitForm:"forms.fill", uploadAttachment:"forms.fill",
  correctSubmission:"forms.responses.correct", reviewSubmission:"forms.responses.correct", readCatalog:"forms.view",
};
function deny(): never { throw new TRPCError({code:"FORBIDDEN",message:"A autorização do formulário foi revogada ou não corresponde ao recurso."}); }
export type FormWriteCheck = { incidentStatus?: string; incidentCategory?: string; check(): void };
export type FormWriteAuthorizer = (tx: FormTx, method: FormAuthorizationMethod, input: any)=>Promise<FormWriteCheck>;

function forbidden(error:unknown):boolean {
  return error instanceof TRPCError && error.code==="FORBIDDEN";
}

/** Catalog templates are shared within one tenant, including with a valid
 * team/unit grant. Never turn a grant for a different tenant into access. */
async function lockCatalogGrants(tx:FormTx,scope:LockedMutationPermissionScope,tenantId:number) {
  if(!scope.usesDynamicRoles)return scope.grants;
  const eligible:typeof scope.grants=[];
  for(const grant of scope.grants){
    if(isCanonicalGlobalScope(grant)){eligible.push(grant);continue;}
    if(grant.organizationId!==null&&grant.organizationId!==tenantId)continue;
    if(grant.teamId!==null){
      const [team]=await tx.select().from(teams).where(eq(teams.id,grant.teamId)).limit(1).for("share");
      if(!team?.active||team.organizationId!==tenantId||!evaluateTeamScope([grant],team,tenantId))continue;
      if(team.organizationalUnitId!==null){
        const [unit]=await tx.select().from(organizationalUnits).where(eq(organizationalUnits.id,team.organizationalUnitId)).limit(1).for("share");
        if(!unit?.active||unit.organizationId!==tenantId)continue;
      }
    }else if(grant.organizationId!==tenantId)continue;
    if(grant.organizationalUnitId!==null){
      const [unit]=await tx.select().from(organizationalUnits).where(eq(organizationalUnits.id,grant.organizationalUnitId)).limit(1).for("share");
      if(!unit?.active||unit.organizationId!==tenantId)continue;
    }
    eligible.push(grant);
  }
  return eligible;
}

/** Same connection and lock order as operational writes: actor, registry,
 * live grants, tenant, actual contextual resource. No provider I/O here. */
export async function lockFormWrite(
  tx: FormTx, tenantId: number, expected: Pick<User,"id"|"role"|"operationalRole"|"teamId">,
  identity: LocalSessionIdentity, method: FormAuthorizationMethod, input: any,
): Promise<FormWriteCheck> {
  if (input.actorUserId !== expected.id) deny();
  const [actor] = await tx.select().from(users).where(eq(users.id, expected.id)).limit(1).for("update");
  await assertOperationalSessionAtWriteBoundary({
    identity, actorUserId:expected.id, lockUser:async()=>actor,
    lockSession:async()=>(await tx.select().from(localAuthSessions)
      .where(eq(localAuthSessions.sessionHash,hashLocalSessionId(identity.jti))).limit(1).for("update"))[0],
  });
  if (!actor || actor.role!==expected.role || actor.operationalRole!==expected.operationalRole || actor.teamId!==expected.teamId) deny();
  if (method==="reviewSubmission" && actor.operationalRole!=="supervisor" && actor.operationalRole!=="administrador") deny();
  // Both read permissions are alternatives, not a flattened permission plus
  // an unrelated role's scope. Keep each permission with its own grants.
  const scopes:LockedMutationPermissionScope[]=[];
  const required:FormPermission[]=method==="readIncident"
    ? ["forms.responses.view","forms.fill"] : [permissions[method]];
  for(const permission of required){
    try{scopes.push(await getLockedMutationPermission(tx,actor,permission));}
    catch(error){if(method!=="readIncident"||!forbidden(error))throw error;}
  }
  if(scopes.length===0)deny();
  const scope=scopes[0]!;
  const [org]=await tx.select({active:organizations.active}).from(organizations).where(eq(organizations.id,tenantId)).limit(1).for("share");
  if(!org?.active)deny();
  // Only the persisted submission can identify its context for existing submissions.
  const reading=method==="readIncident"||method==="readCatalog";
  let type=method==="readIncident"?"incident":method==="readCatalog"?undefined:input.contextType;
  let id=method==="readIncident"?input.incidentId:method==="readCatalog"?undefined:input.contextId;
  if (!reading && input.submissionId!==undefined) {
    const [submission]=await tx.select({contextType:formSubmissions.contextType,contextId:formSubmissions.contextId})
      .from(formSubmissions).where(and(eq(formSubmissions.tenantId,tenantId),eq(formSubmissions.id,Number(input.submissionId)))).limit(1).for("update");
    if(!submission)deny();
    type=submission.contextType;id=submission.contextId;
  }
  let incidentId:number|undefined, contextTeamId:number|null|undefined, incidentStatus:string|undefined, incidentCategory:string|undefined;
  if(type==="incident" || type==="field_activity") {
    if(typeof id!=="string" || !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id)<=0)deny();
    if(type==="field_activity"){
      const [assignment]=await tx.select({incidentId:incidentAssignments.incidentId,teamId:incidentAssignments.teamId})
        .from(incidentAssignments).where(eq(incidentAssignments.id,Number(id))).limit(1).for("share");
      if(!assignment)deny();
      incidentId=assignment.incidentId;contextTeamId=assignment.teamId;
      if(actor.operationalRole==="agente"&&actor.teamId!==contextTeamId)deny();
    } else incidentId=Number(id);
    const [incident]=await tx.select().from(incidents).where(eq(incidents.id,incidentId)).limit(1).for("share");
    const [mapping]=await tx.select({organizationId:incidentTenantScopes.organizationId}).from(incidentTenantScopes)
      .where(eq(incidentTenantScopes.incidentId,incidentId)).limit(1).for("share");
    if(!incident||mapping?.organizationId!==tenantId)deny();
    assertCanReadIncident(actor,incident);
    if(type==="incident") {contextTeamId=incident.assignedTeamId;incidentStatus=incident.status;incidentCategory=incident.category;}
  }
  const [team]=contextTeamId!=null ? await tx.select().from(teams).where(eq(teams.id,contextTeamId)).limit(1).for("share") : [];
  if(contextTeamId!=null&&(!team?.active||team.organizationId!==tenantId))deny();
  if(team?.organizationalUnitId!=null){
    const [unit]=await tx.select({active:organizationalUnits.active,organizationId:organizationalUnits.organizationId})
      .from(organizationalUnits).where(eq(organizationalUnits.id,team.organizationalUnitId)).limit(1).for("share");
    if(!unit?.active||unit.organizationId!==tenantId)deny();
  }
  if(!scope.usesDynamicRoles&&!hasBaseSuperAdministratorAccess(actor,ENV.ownerOpenId)){
    if(!actor.teamId)deny();
    const [membership]=await tx.select({organizationId:teams.organizationId,active:teams.active}).from(teams)
      .where(eq(teams.id,actor.teamId)).limit(1).for("share");
    if(!membership?.active||membership.organizationId!==tenantId)deny();
  }
  const catalogGrants=method==="readCatalog"?await lockCatalogGrants(tx,scope,tenantId):[];
  const check=()=>{
    if(identity.expiresAt.getTime()<=Date.now())throw new TRPCError({code:"UNAUTHORIZED",message:"Sessão expirada."});
    // A context-free write requires a tenant-wide grant, not a grant on
    // some unrelated team. The target-specific grant must still be current.
    if(method==="readCatalog"){
      const now=Date.now();
      if(scope.usesDynamicRoles&&!catalogGrants.some(grant=>grant.expiresAt===null||
        (grant.expiresAt instanceof Date&&Number.isFinite(grant.expiresAt.getTime())&&grant.expiresAt.getTime()>now)))deny();
      return;
    }
    if(method==="readIncident"){
      for(const candidate of scopes){
        try{assertLockedMutationTarget(candidate,team,tenantId);return;}
        catch(error){if(!forbidden(error))throw error;}
      }
      deny();
    }
    assertLockedMutationTarget(scope,team,tenantId);
  };
  check();
  return {incidentStatus,incidentCategory,check};
}
