import { randomUUID } from "node:crypto";
import { and, eq, lt, or, sql } from "drizzle-orm";
import { formAttachmentUploadAttempts as attempts } from "../../drizzle/formAttachmentUploadSchema";
import { formSubmissions } from "../../drizzle/formsSchema";
import { getDb } from "../db";
import { storagePutReservedFormAttachment } from "../storage";
import { createFormRepositoryDbAdapter } from "./formRepositoryDbAdapter";
import { createFormAuditAdapter } from "./formAuditAdapter";
import { createFormsComposition, type FormAttachmentStoreInput } from "./formComposition";
import { prepareFormAttachment } from "./formAttachments";
import type { StoredFormAttachment, FormServicePorts } from "./formService";
import type { FormDb, FormTx, FormWriteAuthorizer, FormWriteMethod, FormReadMethod, FormWriteCheck } from "./formWriteAuthorization";

type Dependencies = {
  getDb: typeof getDb;
  authorize: FormWriteAuthorizer;
  upload?: typeof storagePutReservedFormAttachment;
};
const unavailableStore = async (): Promise<StoredFormAttachment> => {throw new Error("Armazenamento fora da reserva de formulário.");};

/** Production service, with a transaction-scoped repository, audit and outbox.
 * The raw adapters remain usable by isolated tests and internal fixtures. */
export function createTransactionalFormsService(tenantId:number,deps:Dependencies) {
  async function db() {
    const d=await deps.getDb();
    if(!d)throw new Error("Banco de dados indisponível para formulários.");
    return d;
  }
  function composition(provider:{getDb:typeof getDb},attachmentStore=unavailableStore as (input:FormAttachmentStoreInput)=>Promise<StoredFormAttachment>,publishAttachment?:FormServicePorts["publishAttachment"],lockReads=false) {
    return createFormsComposition({tenantId,persistence:createFormRepositoryDbAdapter(provider,lockReads),
      audit:createFormAuditAdapter(provider),attachmentStore,publishAttachment});
  }
  function scoped(tx:FormTx) {
    // The MySQL transaction implements the adapter's query API; nested
    // adapter transactions become savepoints, not independent commits.
    return composition({getDb:async()=>tx as unknown as FormDb},undefined,undefined,true);
  }
  const base=composition(deps).service;
  async function atomic<M extends Exclude<FormWriteMethod,"uploadAttachment">>(method:M,input:Parameters<typeof base[M]>[0]):Promise<Awaited<ReturnType<typeof base[M]>>> {
    const d=await db();
    return d.transaction(async tx=>{
      const auth=await deps.authorize(tx,method,input);
      const service=scoped(tx).service;
      const safeInput=method==="submitForm"||method==="correctSubmission"?{...input,incidentStatus:auth.incidentStatus}:input;
      const result=await (service[method] as (input:any)=>any)(safeInput);
      auth.check();
      return result;
    },{isolationLevel:"read committed"});
  }
  /** Hold the same actor, session, grant and target locks until the
   * tenant-bound read finishes. Never return data on failed revalidation. */
  async function authorizedRead<T>(method:FormReadMethod,input:{actorUserId:number},query:(service:typeof base,auth:FormWriteCheck)=>Promise<T>):Promise<T>{
    const d=await db();
    return d.transaction(async tx=>{
      const auth=await deps.authorize(tx,method,input);
      // Snapshot reads use the same connection and avoid taking unnecessary
      // write locks on template/version rows already protected by tenant scope.
      const service=composition({getDb:async()=>tx as unknown as FormDb}).service;
      const result=await query(service,auth);
      auth.check();
      return result;
    },{isolationLevel:"repeatable read"});
  }
  async function uploadAttachment(input:Parameters<typeof base.uploadAttachment>[0]) {
    const d=await db();
    let reservation:{attemptId:string;storageKey:string;sha256:string;sizeBytes:number}|undefined;
    const store=async(metadata:FormAttachmentStoreInput):Promise<StoredFormAttachment>=>{
      const prepared=prepareFormAttachment(metadata);
      const candidate={attemptId:randomUUID(),storageKey:prepared.storageKey,sha256:prepared.sha256,sizeBytes:prepared.sizeBytes};
      await d.transaction(async tx=>{
        const auth=await deps.authorize(tx,"uploadAttachment",input);
        const [submission]=await tx.select({status:formSubmissions.status}).from(formSubmissions)
          .where(and(eq(formSubmissions.tenantId,tenantId),eq(formSubmissions.id,input.submissionId))).limit(1).for("update");
        if(!submission||submission.status!=="in_progress")throw new Error("Submissão fora de preenchimento.");
        await tx.insert(attempts).values({...candidate,tenantId,submissionId:input.submissionId,actorUserId:input.actorUserId});
        auth.check();
      });
      reservation=candidate;
      // No database lock across the external provider operation.
      const stored=await (deps.upload??storagePutReservedFormAttachment)(candidate.storageKey,metadata.bytes,metadata.mimeType,AbortSignal.timeout(15000));
      if(stored.key!==candidate.storageKey)throw new Error("Chave de anexo divergente da reserva.");
      return {storageKey:stored.key,sha256:candidate.sha256,sizeBytes:candidate.sizeBytes,fileName:metadata.fileName,mimeType:metadata.mimeType,kind:metadata.kind,malwareScan:{status:"not_configured"}};
    };
    const publish:NonNullable<FormServicePorts["publishAttachment"]>=async(_,stored,write)=>{
      const candidate=reservation;
      if(!candidate)throw new Error("Reserva durável de anexo ausente.");
      await d.transaction(async tx=>{
        const auth=await deps.authorize(tx,"uploadAttachment",input);
        const [row]=await tx.select().from(attempts).where(eq(attempts.attemptId,candidate.attemptId)).limit(1).for("update");
        if(!row||row.state!=="reserved"||row.tenantId!==tenantId||row.submissionId!==input.submissionId||
          row.actorUserId!==input.actorUserId||row.storageKey!==stored.storageKey||row.sha256!==stored.sha256||row.sizeBytes!==stored.sizeBytes)
          throw new Error("Reserva de anexo inválida.");
        const {repository,audit}=scoped(tx);
        await write(repository,audit);
        const [result]=await tx.update(attempts).set({state:"committed"})
          .where(and(eq(attempts.attemptId,candidate.attemptId),eq(attempts.state,"reserved")));
        if(result.affectedRows!==1)throw new Error("Reserva de anexo desatualizada.");
        auth.check();
      },{isolationLevel:"read committed"});
    };
    try{return await composition(deps,store,publish).service.uploadAttachment(input);}
    catch(error){
      // Never relabel a commit whose acknowledgement was lost. On DB failure,
      // the original durable reservation still appears in the stale inventory.
      if(reservation)try{
        await d.update(attempts).set({state:"cleanup_required"})
          .where(and(eq(attempts.attemptId,reservation.attemptId),eq(attempts.state,"reserved")));
      }catch{/* preserve the original error */}
      throw error;
    }
  }
  return {
    ...base,
    list:(input:{actorUserId:number})=>authorizedRead("readCatalog",input,service=>service.list()),
    get:(input:Parameters<typeof base.get>[0]&{actorUserId:number})=>authorizedRead("readCatalog",input,service=>service.get(input)),
    forIncident:(input:Parameters<typeof base.forIncident>[0]&{actorUserId:number})=>
      authorizedRead("readIncident",input,(service,auth)=>service.forIncident({
        incidentId:input.incidentId,incidentCategory:auth.incidentCategory,
      })),
    createDraft:(input:Parameters<typeof base.createDraft>[0])=>atomic("createDraft",input),
    updateDraft:(input:Parameters<typeof base.updateDraft>[0])=>atomic("updateDraft",input),
    createNewVersion:(input:Parameters<typeof base.createNewVersion>[0])=>atomic("createNewVersion",input),
    publishFormVersion:(input:Parameters<typeof base.publishFormVersion>[0])=>atomic("publishFormVersion",input),
    disableForm:(input:Parameters<typeof base.disableForm>[0])=>atomic("disableForm",input),
    bindForm:(input:Parameters<typeof base.bindForm>[0])=>atomic("bindForm",input),
    startSubmission:(input:Parameters<typeof base.startSubmission>[0])=>atomic("startSubmission",input),
    submitForm:(input:Parameters<typeof base.submitForm>[0])=>atomic("submitForm",input),
    correctSubmission:(input:Parameters<typeof base.correctSubmission>[0])=>atomic("correctSubmission",input),
    reviewSubmission:(input:Parameters<typeof base.reviewSubmission>[0])=>atomic("reviewSubmission",input),
    uploadAttachment,
  };
}

/** Internal, read-only candidate inventory. Never signs URLs or deletes
 * objects; a stale reservation might contain a completed provider PUT. */
export async function listFormAttachmentReconciliationCandidates(
  input:{tenantId:number;limit:number;now?:Date},provider:{getDb:typeof getDb}={getDb},
) {
  const {tenantId,limit}=input,now=input.now??new Date();
  if(!Number.isSafeInteger(tenantId)||tenantId<=0||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isFinite(now.getTime()))
    throw new Error("Parâmetros de conciliação inválidos.");
  const d=await provider.getDb();if(!d)throw new Error("Banco de dados indisponível.");
  const cutoff=new Date(now.getTime()-30*60_000);
  return d.select({attemptId:attempts.attemptId,submissionId:attempts.submissionId,state:attempts.state,updatedAt:attempts.updatedAt})
    .from(attempts).where(and(eq(attempts.tenantId,tenantId),
      or(eq(attempts.state,"cleanup_required"),eq(attempts.state,"committed"),and(eq(attempts.state,"reserved"),lt(attempts.updatedAt,cutoff))),
      sql`NOT EXISTS (SELECT 1 FROM form_attachments AS fa WHERE fa.storage_key = ${attempts.storageKey})`))
    .orderBy(attempts.updatedAt,attempts.attemptId).limit(limit);
}
