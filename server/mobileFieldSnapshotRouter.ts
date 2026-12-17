/** F72: opt-in same-origin web session snapshot, not a native bearer route.
 * Default disabled. The established protectedProcedure owns authentication.
 */
import {TRPCError} from "@trpc/server";
import type {User} from "../drizzle/schema";
import {protectedProcedure,router} from "./_core/trpc";
import {assertOwnTeam} from "./authorization";
import {assertTeamScope} from "./accessControl";
import {requireActiveTenant,assertTeamTenant} from "./tenantOperational";
import {readCandidateFieldSnapshot} from "./mobileFieldSnapshot";

type Dependencies={
  enabled:()=>boolean;
  tenant:typeof requireActiveTenant;
  teamTenant:typeof assertTeamTenant;
  permission:typeof assertTeamScope;
  read:typeof readCandidateFieldSnapshot;
};
const defaults:Dependencies={
  enabled:()=>process.env.MOBILE_FIELD_SNAPSHOT_ENABLED==="1",
  tenant:requireActiveTenant,teamTenant:assertTeamTenant,
  permission:assertTeamScope,read:readCandidateFieldSnapshot,
};
function ownTeam(user:User):number {
  const id=user.teamId;
  if(user.active!==true||user.operationalRole!=="agente"||
     typeof id!=="number"||!Number.isSafeInteger(id)||id<=0)
    throw new TRPCError({code:"FORBIDDEN",message:"Agente sem equipe autorizada."});
  assertOwnTeam(user,id);
  return id;
}
export function createMobileFieldSnapshotRouter(deps:Dependencies=defaults){
  return router({
    snapshot:protectedProcedure.query(async({ctx})=>{
      if(!deps.enabled())throw new TRPCError({code:"NOT_FOUND",message:"Consulta consolidada indisponível."});
      const teamId=ownTeam(ctx.user);
      const organizationId=await deps.tenant(ctx.user,ctx.req);
      const authorize=async()=>{
        await deps.teamTenant(organizationId,teamId);
        await deps.permission(ctx.user,teamId,"occurrences.view",organizationId);
        await deps.permission(ctx.user,teamId,"occurrences.transition",organizationId);
      };
      await authorize();
      const result=await deps.read({userId:ctx.user.id,organizationId,teamId});
      // Deny scope changes detected during the read. This is not a substitute
      // for write-boundary permission validation on any subsequent command.
      if(await deps.tenant(ctx.user,ctx.req)!==organizationId)
        throw new TRPCError({code:"FORBIDDEN",message:"Escopo alterado durante a consulta."});
      await authorize();
      return result;
    }),
  });
}
