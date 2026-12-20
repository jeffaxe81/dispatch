/**
 * Real MySQL concurrency regression for form submissions. Disposable CI only.
 * Two independent connection pools exercise the actual service and adapter;
 * a controlled attachment-store pause models provider I/O without credentials.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import mysql, { type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { createFormRepositoryDbAdapter } from "../../server/forms/formRepositoryDbAdapter";
import { createFormRepository } from "../../server/forms/formRepository";
import { createFormService, type FormServicePorts } from "../../server/forms/formService";
import { createFormAuditAdapter } from "../../server/forms/formAuditAdapter";

function guardedUrl(): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (process.env.CI !== "true" || process.env.NODE_ENV !== "test" ||
      process.env.AXE_FORMS_MYSQL_SMOKE !== "1" || url.protocol !== "mysql:" ||
      url.hostname !== "127.0.0.1" || url.pathname !== "/dispatch_forms_ci")
    throw new Error("Refusing forms smoke outside disposable CI database.");
  return url.href;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

async function main() {
  const url=guardedUrl();
  const poolA=mysql.createPool(url),poolB=mysql.createPool(url);
  try {
    const [version]=await poolA.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS ver");
    assert.equal(version[0]?.db,"dispatch_forms_ci");
    assert.match(String(version[0]?.ver),/^8\.4\./);
    const suffix=randomUUID().replaceAll("-","").slice(0,16);
    const [org]=await poolA.execute<ResultSetHeader>("INSERT INTO organizations (code,name) VALUES (?,?)",["FC"+suffix,"Disposable forms CI"]);
    const [foreign]=await poolA.execute<ResultSetHeader>("INSERT INTO organizations (code,name) VALUES (?,?)",["FX"+suffix,"Foreign forms CI"]);
    const [actor]=await poolA.execute<ResultSetHeader>("INSERT INTO users (openId,name,loginMethod) VALUES (?,?,'local_password')",["forms-ci-"+suffix,"Disposable forms actor"]);
    const tenantId=org.insertId, userId=actor.insertId;
    const definition={schemaVersion:1 as const,title:"Concurrency smoke", fields:[
      {id:"notes",key:"notes",label:"Notes",type:"short_text" as const,required:true},
      {id:"foto",key:"foto",label:"Photo",type:"image" as const,required:false},
    ]};
    const [form]=await poolA.execute<ResultSetHeader>(
      "INSERT INTO form_templates (tenant_id,code,name,status,created_by_user_id) VALUES (?,?,?,'active',?)",
      [tenantId,"FC"+suffix,"Concurrency smoke",userId]);
    const encoded=JSON.stringify(definition);
    const [versionRow]=await poolA.execute<ResultSetHeader>(
      "INSERT INTO form_versions (tenant_id,form_id,version,definition,definition_hash,status,created_by_user_id) VALUES (?,?,1,?,?,'published',?)",
      [tenantId,form.insertId,encoded,createHash("sha256").update(encoded).digest("hex"),userId]);
    const formId=form.insertId,formVersionId=versionRow.insertId;
    const providerA={getDb:async()=>drizzle(poolA)},providerB={getDb:async()=>drizzle(poolB)};
    const rawA=createFormRepositoryDbAdapter(providerA),rawB=createFormRepositoryDbAdapter(providerB);
    const repoA=createFormRepository(tenantId,rawA),repoB=createFormRepository(tenantId,rawB);
    const createSubmission=async()=>{
      const [result]=await poolA.execute<ResultSetHeader>(
        "INSERT INTO form_submissions (tenant_id,form_id,form_version_id,status,answers,created_by_user_id) VALUES (?,?,?,'in_progress',?,?)",
        [tenantId,formId,formVersionId,"{}",userId]);
      return result.insertId;
    };
    const service=(repo:typeof repoA, provider:typeof providerA, attachments?:FormServicePorts["attachments"])=> createFormService(tenantId,{
      repository:repo, audit:createFormAuditAdapter(provider),
      events:{append:async event=>{const{tenantId:_tenant,...rest}=event;await repo.appendDomainEvent(rest);}},
      attachments,
    });
    const submit=(submissionId:number,notes:string,ms=0)=>({submissionId,formId,formVersionId,answers:{notes},actorUserId:userId,now:new Date(Date.now()+ms)});
    const effectCounts=async (submissionId:number)=>{
      const [audit]=await poolA.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE resource_type='form_submission' AND resource_id=? AND action='submit'",[submissionId]);
      const [events]=await poolA.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM form_domain_events WHERE tenant_id=? AND aggregate_id=? AND event_type='submission.submitted'",[tenantId,String(submissionId)]);
      const [attachments]=await poolA.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM form_attachments WHERE tenant_id=? AND submission_id=?",[tenantId,submissionId]);
      const [attachAudits]=await poolA.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE resource_type='form_submission' AND resource_id=? AND action='attach'",[submissionId]);
      return [Number(audit[0]?.n),Number(events[0]?.n),Number(attachments[0]?.n),Number(attachAudits[0]?.n)];
    };
    // Force both requests to read in_progress before either can finalize.
    const raceId=await createSubmission(), barrier=deferred();
    let reads=0;
    const waiting=(repository:typeof repoA)=>({...repository,getSubmission:async(id:number)=>{
      const snapshot=await repository.getSubmission(id);
      if(++reads===2)barrier.resolve();
      await barrier.promise;return snapshot;
    }});
    const parallel=await Promise.allSettled([
      service(waiting(repoA),providerA).submitForm(submit(raceId,"first")),
      service(waiting(repoB),providerB).submitForm(submit(raceId,"second",1000)),
    ]);
    assert.equal(parallel.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(parallel.filter(x=>x.status==="rejected").length,1);
    const loser=parallel.find(x=>x.status==="rejected") as PromiseRejectedResult;
    assert.match(String(loser.reason),/já finalizada/);
    assert.deepEqual(await effectCounts(raceId),[1,1,0,0]);
    assert.equal((await repoA.getSubmission(raceId))?.status,"submitted");
    console.log("PASS: two real MySQL replicas, concurrent finalization: one winner, one rejection, one audit and one outbox event.");

    // Pause after service validation, before simulated provider upload returns.
    const lateId=await createSubmission(), entered=deferred(), uploaded=deferred();
    const bytes=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    const digest=createHash("sha256").update(bytes).digest("hex");
    const attachmentInput={submissionId:lateId,fieldKey:"foto",kind:"image" as const,fileName:"synthetic.png",mimeType:"image/png",bytes,actorUserId:userId,now:new Date()};
    const delayed=service(repoA,providerA,{store:async input=>{
      entered.resolve();await uploaded.promise;
      return {storageKey:"synthetic-"+suffix,sha256:digest,sizeBytes:input.bytes.length,mimeType:input.mimeType,fileName:input.fileName,kind:input.kind,malwareScan:{status:"not_configured"}};
    }});
    const late=delayed.uploadAttachment(attachmentInput);
    // Attach rejection handler before releasing the gate to avoid unhandled rejection.
    const lateCheck=assert.rejects(late,/fora de preenchimento/);
    await entered.promise;
    try { await service(repoB,providerB).submitForm(submit(lateId,"closed first")); }
    finally { uploaded.resolve(); }
    await lateCheck;
    assert.deepEqual(await effectCounts(lateId),[1,1,0,0]);
    console.log("PASS: provider I/O completes after submission finalized; no attachment row or attachment audit.");

    // An attachment that commits BEFORE finalization must invalidate the stale
    // answer snapshot; an explicit retry from a fresh snapshot can finalize.
    const staleId=await createSubmission(), read=deferred(), release=deferred();
    const snapshotRepo={...repoA,getSubmission:async(id:number)=>{
      const snapshot=await repoA.getSubmission(id);read.resolve();await release.promise;return snapshot;
    }};
    const stale=service(snapshotRepo,providerA).submitForm(submit(staleId,"reload"));
    const staleCheck=assert.rejects(stale,/Anexos alterados/);
    await read.promise;
    try {
      await rawB.createAttachment({tenantId,submissionId:staleId,revisionId:null,fieldKey:"foto",kind:"image",
        storageKey:"synthetic-fresh-"+suffix,fileName:"new.png",mimeType:"image/png",sizeBytes:8,sha256:digest,createdByUserId:userId});
    } finally { release.resolve(); }
    await staleCheck;
    assert.deepEqual(await effectCounts(staleId),[0,0,1,0]);
    assert.equal((await repoA.getSubmission(staleId))?.status,"in_progress");
    await service(repoB,providerB).submitForm(submit(staleId,"fresh"));
    const final=await repoA.getSubmission(staleId);
    assert.equal(final?.status,"submitted");
    assert.equal(final?.answers.foto,"new.png");
    assert.deepEqual(await effectCounts(staleId),[1,1,1,0]);
    console.log("PASS: stale attachment snapshot denied; fresh retry publishes only the actual persisted attachment answer.");

    const otherId=await createSubmission();
    await assert.rejects(rawB.createAttachment({tenantId:foreign.insertId,submissionId:otherId,revisionId:null,fieldKey:"foto",kind:"image",storageKey:"foreign",fileName:"x.png",mimeType:"image/png",sizeBytes:8,sha256:digest,createdByUserId:userId}),/não encontrada/);
    await assert.rejects(rawB.finalizeSubmission({tenantId:foreign.insertId,submissionId:otherId,answers:{notes:"foreign"},submittedByUserId:userId,submittedAt:new Date(),expectedAttachmentIds:[]}),/não encontrada/);
    assert.deepEqual(await effectCounts(otherId),[0,0,0,0]);
    console.log("PASS: wrong-tenant attachment and finalization rejected without side effects.");
  } finally { await Promise.all([poolA.end(),poolB.end()]); }
}
main().catch(error=>{console.error(error instanceof Error?error.message:"Forms MySQL smoke failed");process.exitCode=1;});
