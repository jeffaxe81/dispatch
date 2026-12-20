import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const signer = vi.hoisted(()=>vi.fn());
vi.mock("./storage",()=>({storageGetSignedUrl:signer}));
vi.mock("./_core/env",()=>({ENV:{forgeApiUrl:"https://forge.example"}}));
import { approvedEvidenceDownloadUrl, readVerifiedEvidence, readPrivateProfilePhoto } from "./verifiedEvidenceDownload";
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

describe("private profile photo downloads",()=>{
  const photo=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  it("reads bounded image bytes inline without trusting a second GET",async()=>{
    const get=vi.fn().mockResolvedValue(new Response(photo,{headers:{"content-type":"image/png","content-length":String(photo.length)}}));
    vi.stubGlobal("fetch",get);
    expect(await readPrivateProfilePhoto("test","image/png")).toEqual(photo);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(expect.any(URL),expect.objectContaining({redirect:"error",cache:"no-store"}));
  });
  it.each([
    {label:"wrong MIME",body:photo,headers:{"content-type":"text/html"}},
    {label:"invalid signature",body:Buffer.from("<html>"),headers:{"content-type":"image/png"}},
    {label:"excess streamed size",body:Buffer.alloc(2*1024*1024+1),headers:{"content-type":"image/png"}},
    {label:"excess declared size",body:photo,headers:{"content-type":"image/png","content-length":"2097153"}},
    {label:"wrong declared size",body:photo,headers:{"content-type":"image/png","content-length":"9"}},
    {label:"compressed response",body:photo,headers:{"content-type":"image/png","content-encoding":"gzip"}},
  ])("rejects $label",async({body,headers})=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(body,{headers:headers as Record<string,string>})));
    await expect(readPrivateProfilePhoto("test","image/png")).rejects.toThrow();
  });
  it("accepts original bytes when the reservation digest and length match",async()=>{
    const original=Buffer.concat([photo,Buffer.from("original")]);
    const integrity={digest:createHash("sha256").update(original).digest("hex"),byteSize:original.length};
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(original,{headers:{"content-type":"image/png"}})));
    expect(await readPrivateProfilePhoto("test","image/png",integrity)).toEqual(original);
  });
  it("rejects same-size, valid-signature replaced image bytes",async()=>{
    const original=Buffer.concat([photo,Buffer.from("original")]);
    const replacement=Buffer.concat([photo,Buffer.from("replaced")]);
    const integrity={digest:createHash("sha256").update(original).digest("hex"),byteSize:original.length};
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(replacement,{headers:{"content-type":"image/png"}})));
    await expect(readPrivateProfilePhoto("test","image/png",integrity)).rejects.toThrow(/integrity mismatch/);
  });
  it("rejects streamed byte lengths different from the committed reservation",async()=>{
    const integrity={digest:createHash("sha256").update(photo).digest("hex"),byteSize:photo.length+1};
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(photo,{headers:{"content-type":"image/png"}})));
    await expect(readPrivateProfilePhoto("test","image/png",integrity)).rejects.toThrow(/Invalid photo bytes/);
  });
  it("rejects invalid reservation metadata before presign",async()=>{
    await expect(readPrivateProfilePhoto("test","image/png",{digest:"invalid",byteSize:8})).rejects.toThrow(/Invalid photo metadata/);
    expect(signer).not.toHaveBeenCalled();
  });
  it("rejects an unapproved photo URL before fetch",async()=>{
    signer.mockResolvedValue("https://unapproved.example/object");
    const get=vi.fn();vi.stubGlobal("fetch",get);
    await expect(readPrivateProfilePhoto("test","image/png")).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});
