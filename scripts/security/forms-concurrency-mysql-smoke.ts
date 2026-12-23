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
import { createTransactionalFormsService, listFormAttachmentReconciliationCandidates } from "../../server/forms/formTransactionalService";
import { lockFormWrite } from "../../server/forms/formWriteAuthorization";
import { hashLocalSessionId } from "../../server/localAuthSessions";
import { accessRoles, accessPermissions, rolePermissions, userRoleAssignments, teams, incidents } from "../../drizzle/schema";
import { incidentTenantScopes } from "../../drizzle/tenantScopeSchema";
import { formBindings, formSubmissions } from "../../drizzle/formsSchema";
import { eq } from "drizzle-orm";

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
    // Use the production transactional composition and a real durable session.
    await poolA.execute("UPDATE users SET role='admin', operational_role='administrador' WHERE id=?",[userId]);
    const expected={id:userId,role:"admin" as const,operationalRole:"administrador" as const,teamId:null};
    const identity={userId,jti:createHash("sha256").update(randomUUID()).digest("hex"),expiresAt:new Date(Math.floor(Date.now()/1000)*1000+600_000)};
    const sessionHash=hashLocalSessionId(identity.jti);
    await poolA.execute("INSERT INTO local_auth_sessions (session_hash,user_id,expires_at) VALUES (?,?,?)",[sessionHash,userId,identity.expiresAt]);
    const transactional=(upload?:Parameters<typeof createTransactionalFormsService>[1]["upload"])=>createTransactionalFormsService(tenantId,{
      ...providerA,authorize:(tx,method,input)=>lockFormWrite(tx,tenantId,expected,identity,method,input),upload,
    });
    const atomicId=await createSubmission(),atomicInput=submit(atomicId,"atomic");
    const duplicateEventId=`submission.submitted:${tenantId}:${atomicId}:${atomicInput.now.getTime()}`;
    // Force the real unique outbox constraint to fail after the submission
    // update and audit INSERT. Both must roll back with the failed event.
    await poolA.execute("INSERT INTO form_domain_events (event_id,tenant_id,event_type,aggregate_type,aggregate_id,actor_user_id,payload,occurred_at) VALUES (?,?,'submission.submitted','submission',?,?,?,?)",
      [duplicateEventId,tenantId,String(atomicId),userId,"{}",atomicInput.now]);
    await assert.rejects(transactional().submitForm(atomicInput));
    assert.equal((await repoA.getSubmission(atomicId))?.status,"in_progress");
    assert.deepEqual(await effectCounts(atomicId),[0,1,0,0]);
    await poolA.execute("DELETE FROM form_domain_events WHERE event_id=?",[duplicateEventId]);
    await transactional().submitForm(atomicInput);
    assert.deepEqual(await effectCounts(atomicId),[1,1,0,0]);
    console.log("PASS: real outbox constraint failure rolls back submission and audit; clean retry commits all three.");

    const goodId=await createSubmission();
    const uploadedKeys:string[]=[];
    const good=transactional(async key=>{uploadedKeys.push(key);return {key,url:"synthetic"};});
    await good.uploadAttachment({...attachmentInput,submissionId:goodId});
    assert.deepEqual(await effectCounts(goodId),[0,0,1,1]);
    const [goodAttempts]=await poolA.execute<RowDataPacket[]>("SELECT state, storage_key FROM form_attachment_upload_attempts WHERE submission_id=?",[goodId]);
    assert.equal(goodAttempts[0]?.state,"committed");
    assert.equal(goodAttempts[0]?.storage_key,uploadedKeys[0]);
    assert.ok(!(await listFormAttachmentReconciliationCandidates({tenantId,limit:100},providerA)).some(x=>x.submissionId===goodId));
    console.log("PASS: exact reserved storage key, attachment, audit and committed reservation agree; live reference excluded from inventory.");
    const fixtureDb=drizzle(poolA);
    const [role]=await fixtureDb.insert(accessRoles).values({code:"FC"+suffix,name:"Synthetic form grant",defaultScope:"organizacao"}).$returningId();
    await fixtureDb.insert(accessPermissions).values({code:"forms.fill",resource:"forms",action:"fill"}).onDuplicateKeyUpdate({set:{active:true}});
    const [permission]=await fixtureDb.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,"forms.fill"));
    await fixtureDb.insert(rolePermissions).values({roleId:role.id,permissionId:permission.id});
    const [grant]=await fixtureDb.insert(userRoleAssignments).values({userId,roleId:role.id,organizationId:foreign.insertId,active:true}).$returningId();
    // Actual read boundary: the same actor has a valid tenant selection but
    // a forms permission from another organization. No catalog or answer data
    // may be returned on the basis of that unrelated grant.
    await fixtureDb.insert(accessPermissions).values({code:"forms.view",resource:"forms",action:"view"}).onDuplicateKeyUpdate({set:{active:true}});
    const [viewPermission]=await fixtureDb.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,"forms.view"));
    await fixtureDb.insert(rolePermissions).values({roleId:role.id,permissionId:viewPermission.id});
    const makeTeam=async(code:string,organizationId:number)=>{
      const [row]=await fixtureDb.insert(teams).values({code:code+suffix,name:"Synthetic team",agency:"CI",organizationId}).$returningId();
      return row.id;
    };
    const teamA=await makeTeam("FA",tenantId),teamB=await makeTeam("FB",tenantId),teamC=await makeTeam("FC",tenantId);
    const foreignTeam=await makeTeam("FX",foreign.insertId);
    const makeIncident=async(code:string,organizationId:number,assignedTeamId:number|null)=>{
      const [row]=await fixtureDb.insert(incidents).values({
        code:code+suffix,category:"synthetic-category",description:"CI",address:"CI",latitude:"0",longitude:"0",createdByUserId:userId,assignedTeamId,
      }).$returningId();
      await fixtureDb.insert(incidentTenantScopes).values({incidentId:row.id,organizationId});
      return row.id;
    };
    const incidentA=await makeIncident("IA",tenantId,teamA),incidentB=await makeIncident("IB",tenantId,teamB),
      incidentC=await makeIncident("IC",tenantId,teamC),teamless=await makeIncident("IN",tenantId,null),
      foreignIncident=await makeIncident("IX",foreign.insertId,foreignTeam);
    const [binding]=await fixtureDb.insert(formBindings).values({tenantId,formId,formVersionId,contextType:"incident_category",
      contextId:"synthetic-category",createdByUserId:userId}).$returningId();
    const [spoofBinding]=await fixtureDb.insert(formBindings).values({tenantId,formId,formVersionId,contextType:"incident_category",
      contextId:"spoofed-category",createdByUserId:userId}).$returningId();
    for(const [incidentId,notes] of [[incidentA,"A"],[incidentB,"B"],[incidentC,"C"],[teamless,"N"]] as const)
      await fixtureDb.insert(formSubmissions).values({tenantId,formId,formVersionId,contextType:"incident",contextId:String(incidentId),
        status:"submitted",answers:{notes},createdByUserId:userId});
    const readInput=(incidentId:number)=>({incidentId:String(incidentId),actorUserId:userId,incidentCategory:"spoofed-category"});
    await assert.rejects(transactional().list({actorUserId:userId}),/autorização|escopo/i);
    await assert.rejects(transactional().get({actorUserId:userId,formId}),/autorização|escopo/i);
    await assert.rejects(transactional().forIncident(readInput(incidentA)),/autorização|escopo/i);
    console.log("PASS: catalog and incident response reads reject permission grants belonging only to another tenant.");

    const scopedId=await createSubmission();
    await assert.rejects(transactional().submitForm(submit(scopedId,"wrong grant")),/Escopo operacional/);
    assert.deepEqual(await effectCounts(scopedId),[0,0,0,0]);
    await fixtureDb.update(userRoleAssignments).set({organizationId:tenantId}).where(eq(userRoleAssignments.id,grant.id));
    await transactional().submitForm(submit(scopedId,"right grant"));
    assert.deepEqual(await effectCounts(scopedId),[1,1,0,0]);
    console.log("PASS: permission from another tenant is insufficient; grant for actual tenant allows the same mutation.");
    const ownCatalog=await transactional().list({actorUserId:userId});
    assert.ok(ownCatalog.some(form=>form.id===formId));
    assert.equal((await transactional().get({actorUserId:userId,formId})).id,formId);
    const ownIncident=await transactional().forIncident(readInput(incidentA));
    assert.deepEqual(ownIncident.submissions.map(row=>row.answers.notes),["A"]);
    assert.deepEqual(ownIncident.bindings.map(row=>row.id),[binding.id]);
    assert.ok(!ownIncident.bindings.some(row=>row.id===spoofBinding.id));
    await assert.rejects(transactional().forIncident(readInput(foreignIncident)),/autorização|escopo/i);
    console.log("PASS: correct tenant read returns its data and locked incident category; foreign incident and supplied category cannot expand access.");

    // Give forms.fill and forms.view for team A, but responses.view for team B.
    // A different permission's scope must not deny a valid alternative, nor
    // authorize an unrelated team or an unassigned incident.
    await fixtureDb.update(accessRoles).set({defaultScope:"equipe"}).where(eq(accessRoles.id,role.id));
    await fixtureDb.update(userRoleAssignments).set({teamId:teamA}).where(eq(userRoleAssignments.id,grant.id));
    const [readRole]=await fixtureDb.insert(accessRoles).values({code:"FR"+suffix,name:"Synthetic response grant",defaultScope:"equipe"}).$returningId();
    await fixtureDb.insert(accessPermissions).values({code:"forms.responses.view",resource:"forms",action:"responses.view"}).onDuplicateKeyUpdate({set:{active:true}});
    const [readPermission]=await fixtureDb.select({id:accessPermissions.id}).from(accessPermissions).where(eq(accessPermissions.code,"forms.responses.view"));
    await fixtureDb.insert(rolePermissions).values({roleId:readRole.id,permissionId:readPermission.id});
    await fixtureDb.insert(userRoleAssignments).values({userId,roleId:readRole.id,organizationId:tenantId,teamId:teamB,active:true});
    assert.ok((await transactional().list({actorUserId:userId})).some(form=>form.id===formId));
    assert.deepEqual((await transactional().forIncident(readInput(incidentA))).submissions.map(row=>row.answers.notes),["A"]);
    assert.deepEqual((await transactional().forIncident(readInput(incidentB))).submissions.map(row=>row.answers.notes),["B"]);
    await assert.rejects(transactional().forIncident(readInput(incidentC)),/autorização|escopo/i);
    await assert.rejects(transactional().forIncident(readInput(teamless)),/autorização|escopo/i);
    console.log("PASS: permission alternatives retain their own team grants; third team and unassigned incident denied.");

    // Observe the actual MySQL lock on the target while an authorized read
    // is paused. A concurrent reassign cannot slide between check and read.
    const readEntered=deferred(), readRelease=deferred();
    const pausedReader=createTransactionalFormsService(tenantId,{
      ...providerA,authorize:async(tx,method,input)=>{
        const auth=await lockFormWrite(tx,tenantId,expected,identity,method,input);
        readEntered.resolve();await readRelease.promise;return auth;
      },
    });
    const pendingRead=pausedReader.forIncident(readInput(incidentA));
    const readComplete=assert.doesNotReject(pendingRead);
    await Promise.race([readEntered.promise,pendingRead.then(()=>{throw new Error("read did not pause");})]);
    try{
      await assert.rejects(poolB.query("SELECT id FROM incidents WHERE id=? FOR UPDATE NOWAIT",[incidentA]),
        (error:unknown)=>(error as {code?:string}).code==="ER_LOCK_NOWAIT");
    }finally{readRelease.resolve();}
    await readComplete;
    await fixtureDb.update(incidents).set({assignedTeamId:teamC}).where(eq(incidents.id,incidentA));
    await assert.rejects(transactional().forIncident(readInput(incidentA)),/autorização|escopo/i);
    console.log("PASS: real target lock serializes incident reassignment; new team scope is checked on the next read.");

    // Restore an organization-wide fill grant for the existing context-free
    // upload test below; keep the separate response-view role active.
    await fixtureDb.update(accessRoles).set({defaultScope:"organizacao"}).where(eq(accessRoles.id,role.id));
    await fixtureDb.update(userRoleAssignments).set({teamId:null}).where(eq(userRoleAssignments.id,grant.id));


    const revokedId=await createSubmission(),ioEntered=deferred(),ioRelease=deferred();
    const suspended=transactional(async key=>{ioEntered.resolve();await ioRelease.promise;return{key,url:"synthetic"};});
    const pending=suspended.uploadAttachment({...attachmentInput,submissionId:revokedId});
    const denied=assert.rejects(pending,/revogada|expirada/);
    await Promise.race([ioEntered.promise,pending.then(()=>{throw new Error("upload did not pause");})]);
    try {
      const [reserved]=await poolB.execute<RowDataPacket[]>("SELECT state FROM form_attachment_upload_attempts WHERE submission_id=?",[revokedId]);
      assert.equal(reserved[0]?.state,"reserved");
      await poolB.execute("UPDATE local_auth_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE session_hash=?",[sessionHash]);
    }
    finally {ioRelease.resolve();}
    await denied;
    assert.deepEqual(await effectCounts(revokedId),[0,0,0,0]);
    const candidates=await listFormAttachmentReconciliationCandidates({tenantId,limit:100},providerA);
    assert.ok(candidates.some(x=>x.submissionId===revokedId&&x.state==="cleanup_required"));
    assert.ok(!(await listFormAttachmentReconciliationCandidates({tenantId:foreign.insertId,limit:100},providerA)).some(x=>x.submissionId===revokedId));
    await assert.rejects(transactional().submitForm(submit(revokedId,"revoked")),/revogada|expirada/);
    await assert.rejects(transactional().forIncident(readInput(incidentB)),/revogada|expirada/);
    await assert.rejects(transactional().list({actorUserId:userId}),/revogada|expirada/);
    console.log("PASS: logout during provider I/O denies publication and subsequent submit; durable orphan candidate visible only in owning tenant.");

  } finally { await Promise.all([poolA.end(),poolB.end()]); }
}
main().catch(error=>{console.error(error instanceof Error?error.message:"Forms MySQL smoke failed");process.exitCode=1;});
