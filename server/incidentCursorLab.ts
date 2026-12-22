import {createHash} from "node:crypto";
import {TRPCError} from "@trpc/server";
import type {Request} from "express";
import {and,eq,inArray} from "drizzle-orm";
import {incidents,teams,vehicles,type User} from "../drizzle/schema";
import {incidentTenantScopes} from "../drizzle/tenantScopeSchema";
import {getDb,reconcileOperationalRoleWithAssignments,type IncidentListInput} from "./db";
import {authenticateLocalRequest,requireOperationalSessionIdentity} from "./localAuth";
import {assertTeamScope,getAccessSnapshot,resolveAuthorizedTeamFilter} from "./accessControl";
import {assertTeamTenant,incidentTenantListWhere,requireActiveTenant} from "./tenantOperational";
import {incidentListOrder} from "./incidentListOrder";
import {withIncidentStageEntry} from "./incidentStageMetrics";
import {IncidentCursorWindows,IncidentCursorWindowError,MAX_INCIDENT_CURSOR_ROWS,orderCursorRows} from "./incidentCursorWindow";

type CursorInput=IncidentListInput&{cursor:string|null};
const windows=new IncidentCursorWindows();

async function authorize(user:Pick<User,"id">,req:Request,input:CursorInput){
  const auth=await authenticateLocalRequest(req);
  if(!auth||auth.id!==user.id)throw new TRPCError({code:"UNAUTHORIZED"});
  const identity=await requireOperationalSessionIdentity(req,user.id);
  const current=await reconcileOperationalRoleWithAssignments(auth);
  const tenantId=await requireActiveTenant(current,req);
  const teamId=await resolveAuthorizedTeamFilter(current,input.teamId,"occurrences.view");
  if(teamId!==undefined){
    await assertTeamTenant(tenantId,teamId);
    await assertTeamScope(current,teamId,"occurrences.view",tenantId);
  }
  const access=await getAccessSnapshot(current.id);
  // Explicit canonical fields; no search text, identity or coordinates are
  // stored in the cursor. Session, selection and authorization changes reset it.
  const assignments=access.assignments.map(a=>JSON.stringify([
    a.roleCode,a.defaultScope,a.organizationId,a.organizationalUnitId,a.teamId
  ])).sort();
  const scope=createHash("sha256").update(JSON.stringify([
    current.id,identity.jti,current.role,current.operationalRole,current.teamId,tenantId,teamId??null,
    input.teamId??null,input.pageSize,input.search??null,input.status??null,input.priority??null,
    input.sortOrder??"newest",input.openedFrom?.toISOString()??null,input.openedBefore?.toISOString()??null,
    assignments,[...access.permissions].sort(),access.hasHistoricQaRole
  ])).digest("hex");
  return {tenantId,teamId,scope};
}

/**
 * Opt-in isolated contract. The first SELECT materializes only authorized IDs
 * in a frozen order, including ties. Later SELECTs reapply live RBAC and
 * filters before returning data; a revoked/missing member fails the page.
 */
export async function listIncidentCursorForUser(user:Pick<User,"id">,req:Request,input:CursorInput){
  if(process.env.NODE_ENV==="production"||process.env.AXE_INCIDENT_CURSOR_LAB_ENABLED!=="true")
    throw new TRPCError({code:"FORBIDDEN",message:"Paginação por cursor disponível somente no laboratório autorizado."});
  if(input.page!==1||!(input.sortOrder===undefined||input.sortOrder==="newest"||input.sortOrder==="oldest"))
    throw new TRPCError({code:"BAD_REQUEST",message:"Ordem de cursor inválida."});
  const db=await getDb();
  if(!db)throw new TRPCError({code:"INTERNAL_SERVER_ERROR"});
  const before=await authorize(user,req,input);
  const where=incidentTenantListWhere(before.tenantId,{...input,teamId:before.teamId});
  try{
    const page=input.cursor===null
      ? windows.start(before.scope,(await db.select({id:incidents.id}).from(incidents)
          .innerJoin(incidentTenantScopes,eq(incidentTenantScopes.incidentId,incidents.id))
          .where(where).orderBy(...incidentListOrder(input.sortOrder))
          .limit(MAX_INCIDENT_CURSOR_ROWS+1)).map(row=>row.id),input.pageSize)
      : windows.read(before.scope,input.cursor,input.pageSize);
    const live=page.ids.length?await db
      .select({incident:incidents,teamCode:teams.code,teamName:teams.name,vehiclePrefix:vehicles.prefix})
      .from(incidents)
      .innerJoin(incidentTenantScopes,eq(incidentTenantScopes.incidentId,incidents.id))
      .leftJoin(teams,eq(incidents.assignedTeamId,teams.id))
      .leftJoin(vehicles,eq(incidents.assignedVehicleId,vehicles.id))
      .where(and(where,inArray(incidents.id,page.ids))):[];
    const rows=await withIncidentStageEntry(db,orderCursorRows(page.ids,live));
    const after=await authorize(user,req,input);
    if(after.scope!==before.scope)throw new IncidentCursorWindowError();
    // Never present a live stage aggregate as a frozen-window aggregate.
    return {rows,total:page.total,stageSummary:null,nextCursor:page.nextCursor};
  }catch(error){
    if(error instanceof IncidentCursorWindowError)
      throw new TRPCError({code:"CONFLICT",message:error.message});
    throw error;
  }
}
