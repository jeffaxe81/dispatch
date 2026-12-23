import { describe, expect, it, vi } from "vitest";
import { createFormRepositoryDbAdapter } from "./formRepositoryDbAdapter";

const finish = { tenantId:7, submissionId:21, answers:{foto:"original.png"}, submittedByUserId:9,
  submittedAt:new Date("2026-12-20T12:00:00Z"), expectedAttachmentIds:[3] };
const attachment = { tenantId:7, submissionId:21, fieldKey:"foto", kind:"image", storageKey:"synthetic",
  fileName:"new.png", mimeType:"image/png", sizeBytes:8, sha256:"a".repeat(64), createdByUserId:9, revisionId:null };

function harness(status: "in_progress" | "submitted" | null, ids=[3], affectedRows=1) {
  const parentLock=vi.fn(async()=>status===null?[]:[{status}]);
  const attachmentsLock=vi.fn(async()=>ids.map(id=>({id})));
  const select=vi.fn().mockReturnValueOnce({from:()=>({where:()=>({limit:()=>({for:parentLock})})})})
    .mockReturnValueOnce({from:()=>({where:()=>({for:attachmentsLock})})});
  const updateWhere=vi.fn(async()=>[{affectedRows}]);
  const update=vi.fn(()=>({set:()=>({where:updateWhere})}));
  const insert=vi.fn(()=>({values:()=>({$returningId:async()=>[{id:4}]})}));
  const transaction=vi.fn(async(cb:any)=>cb({select,update,insert}));
  return {adapter:createFormRepositoryDbAdapter({getDb:async()=>({transaction})}as any),
    parentLock,attachmentsLock,update,insert};
}

describe("form submission publication boundary",()=>{
  it("does not announce a finalization that lost the submission status race",async()=>{
    const d=harness("submitted");
    await expect(d.adapter.finalizeSubmission(finish)).rejects.toThrow(/já finalizada/);
    expect(d.parentLock).toHaveBeenCalledWith("update");
    expect(d.update).not.toHaveBeenCalled();
  });
  it("does not report success when the compare-and-set affects zero rows",async()=>{
    const d=harness("in_progress",[3],0);
    await expect(d.adapter.finalizeSubmission(finish)).rejects.toThrow(/não pôde ser finalizada/);
  });
  it("rejects an attachment committed after the answer snapshot",async()=>{
    const d=harness("in_progress",[3,4]);
    await expect(d.adapter.finalizeSubmission(finish)).rejects.toThrow(/Anexos alterados/);
    expect(d.attachmentsLock).toHaveBeenCalledWith("share");
    expect(d.update).not.toHaveBeenCalled();
  });
  it("denies publishing an upload after concurrent finalization",async()=>{
    const d=harness("submitted");
    await expect(d.adapter.createAttachment(attachment)).rejects.toThrow(/fora de preenchimento/);
    expect(d.parentLock).toHaveBeenCalledWith("update");
    expect(d.insert).not.toHaveBeenCalled();
  });
  it("denies cross-tenant or missing submission before attachment insert",async()=>{
    const d=harness(null);
    await expect(d.adapter.createAttachment(attachment)).rejects.toThrow(/não encontrada/);
    expect(d.insert).not.toHaveBeenCalled();
  });
  it("allows attachment publication under the current draft parent lock",async()=>{
    const d=harness("in_progress");
    await expect(d.adapter.createAttachment(attachment)).resolves.toEqual({id:4});
    expect(d.parentLock).toHaveBeenCalledWith("update");
    expect(d.insert).toHaveBeenCalledTimes(1);
  });
});
