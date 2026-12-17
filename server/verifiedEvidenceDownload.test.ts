import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const signer = vi.hoisted(()=>vi.fn());
vi.mock("./storage",()=>({storageGetSignedUrl:signer}));
vi.mock("./_core/env",()=>({ENV:{forgeApiUrl:"https://forge.example"}}));
import { approvedEvidenceDownloadUrl, readVerifiedEvidence } from "./verifiedEvidenceDownload";
const bytes=Buffer.from("%PDF-example");
const ref={byteSize:bytes.length,contentType:"application/pdf",digest:createHash("sha256").update(bytes).digest("hex")};
beforeEach(()=>{signer.mockReset();signer.mockResolvedValue("https://forge.example/object?synthetic=token");vi.stubEnv("BUILT_IN_FORGE_DOWNLOAD_ORIGINS","");});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe("verified private downloads",()=>{
  it("returns the exact digest-matched bytes",async()=>{
    const get=vi.fn().mockResolvedValue(new Response(bytes,{headers:{"content-type":"application/pdf"}}));
    vi.stubGlobal("fetch",get);
    expect(await readVerifiedEvidence("test",ref)).toEqual(bytes);
    expect(get).toHaveBeenCalledWith(expect.any(URL),expect.objectContaining({redirect:"error",cache:"no-store"}));
  });
  it.each([
    ["wrong hash",Buffer.from("%PDF-examplf"),"application/pdf",200],
    ["short",bytes.subarray(0,3),"application/pdf",200],
    ["oversized",Buffer.concat([bytes,bytes]),"application/pdf",200],
    ["wrong type",bytes,"text/html",200],
    ["partial",bytes,"application/pdf",206],
    ["provider failure",bytes,"application/pdf",503],
  ] as const)("rejects %s before delivery",async(_label,body,type,status)=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(body,{status,headers:{"content-type":type}})));
    await expect(readVerifiedEvidence("test",ref)).rejects.toThrow();
  });
  it.each(["http://forge.example/object","https://127.0.0.1/object","https://forge.example.evil.test/object","https://user:secret@forge.example/object","https://forge.example/object#fragment"])("rejects unapproved URL %s",async url=>{
    signer.mockResolvedValue(url);
    const get=vi.fn();vi.stubGlobal("fetch",get);
    await expect(readVerifiedEvidence("test",ref)).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
  it("requires explicit exact additional HTTPS storage origin",()=>{
    vi.stubEnv("BUILT_IN_FORGE_DOWNLOAD_ORIGINS","https://objects.example");
    expect(approvedEvidenceDownloadUrl("https://objects.example/data").origin).toBe("https://objects.example");
    expect(()=>approvedEvidenceDownloadUrl("https://objects.example.evil.test/data")).toThrow();
  });
  it("rejects invalid lengths without requesting a signed URL",async()=>{
    await expect(readVerifiedEvidence("test",{...ref,byteSize:8*1024*1024+1})).rejects.toThrow();
    expect(signer).not.toHaveBeenCalled();
  });
});
