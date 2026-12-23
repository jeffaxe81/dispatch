import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), session: vi.fn(), resolve: vi.fn(), digest: vi.fn(), read: vi.fn(), revalidate: vi.fn(), readPhoto: vi.fn(), revalidatePhoto: vi.fn(), sign: vi.fn(), assertPermission: vi.fn(), assertTeamScope: vi.fn(), assertOrganizationPermission: vi.fn(), assertCanRead: vi.fn(), parseTenant: vi.fn(), requireTenant: vi.fn() }));
vi.mock("./localAuth", () => ({ authenticateLocalRequest: mocks.authenticate, requireOperationalSessionIdentity: mocks.session }));
vi.mock("./db", () => ({ getStoredObjectAuthorization: mocks.resolve, getIncidentEvidenceDownloadDigest: mocks.digest, revalidateIncidentEvidenceDownload: mocks.revalidate, revalidateProfilePhotoDownload: mocks.revalidatePhoto }));
vi.mock("./verifiedEvidenceDownload", async importOriginal => ({
  ...await importOriginal<typeof import("./verifiedEvidenceDownload")>(),
  readVerifiedEvidence:mocks.read, readPrivateProfilePhoto:mocks.readPhoto,
}));
vi.mock("./storage", () => ({ storageGetSignedUrl: mocks.sign }));
vi.mock("./accessControl", () => ({ assertPermission: mocks.assertPermission, assertTeamScope: mocks.assertTeamScope, assertOrganizationPermission: mocks.assertOrganizationPermission }));
vi.mock("./tenantOperational", () => ({ parseTenantHeader: mocks.parseTenant, requireActiveTenant: mocks.requireTenant }));
vi.mock("./authorization", () => ({ assertCanReadIncident: mocks.assertCanRead }));

import { registerStorageProxy } from "./_core/storageProxy";

async function withServer(run: (origin: string) => Promise<void>) {
  const app = express();
  registerStorageProxy(app);
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const listening = app.listen(0, () => resolve(listening)); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Servidor indisponível");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

describe("proxy de armazenamento privado", () => {
  const session = { userId:7, jti:"a".repeat(64), expiresAt:new Date(2_000_000_000_000) };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.parseTenant.mockReturnValue(null);
    mocks.requireTenant.mockResolvedValue(10);
    mocks.session.mockResolvedValue(session);
    mocks.revalidate.mockResolvedValue(true);
  });
  it("nega evidência a uma requisição anônima", async () => {
    mocks.authenticate.mockRejectedValueOnce(new Error("sem sessão"));
    await withServer(async origin => {
      const response = await fetch(`${origin}/manus-storage/incident-evidence/1/arquivo.pdf`, { redirect: "manual" });
      expect(response.status).toBe(401);
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  });

  const photo = {ownerUserId:7,contentType:"image/png",updatedAt:new Date(1_800_000_000_000),integrity:{attemptId:null,expected:null}};
  const photoPath="/manus-storage/profile-photos/7/avatar.png";
  const photoBytes=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  const authorizePhoto=()=>{
    mocks.authenticate.mockResolvedValue({id:7});
    mocks.resolve.mockResolvedValue({kind:"profile_photo",...photo});
    mocks.readPhoto.mockResolvedValue(photoBytes);
    mocks.revalidatePhoto.mockResolvedValue(undefined);
  };
  it("entrega a própria foto pelo proxy somente após revalidação, sem URL assinada", async () => {
    authorizePhoto();
    await withServer(async origin => {
      const response = await fetch(origin+photoPath,{redirect:"manual"});
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(photoBytes);
      expect(mocks.revalidatePhoto).toHaveBeenCalledWith({storageKey:"profile-photos/7/avatar.png",session,profile:photo});
      expect(mocks.readPhoto.mock.invocationCallOrder[0]).toBeLessThan(mocks.revalidatePhoto.mock.invocationCallOrder[0]);
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  });
  it("uses the reservation digest and rechecks its exact snapshot after I/O",async()=>{
    authorizePhoto();
    const verified = {...photo,integrity:{attemptId:"synthetic-attempt",expected:{digest:"a".repeat(64),byteSize:8}}};
    mocks.resolve.mockResolvedValue({kind:"profile_photo",...verified});
    await withServer(async origin=>{
      expect((await fetch(origin+photoPath)).status).toBe(200);
      expect(mocks.readPhoto).toHaveBeenCalledWith("profile-photos/7/avatar.png","image/png",verified.integrity.expected);
      expect(mocks.revalidatePhoto).toHaveBeenCalledWith({storageKey:"profile-photos/7/avatar.png",session,profile:verified});
    });
  });
  it("nega foto de outro usuário antes de consultar o provider",async()=>{
    authorizePhoto();
    mocks.authenticate.mockResolvedValue({id:8});
    await withServer(async origin=>{
      expect((await fetch(origin+photoPath)).status).toBe(403);
      expect(mocks.readPhoto).not.toHaveBeenCalled();
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  });
  it.each(["UNAUTHORIZED","FORBIDDEN"] as const)("nega foto quando a revalidação retorna %s",async code=>{
    authorizePhoto();
    mocks.revalidatePhoto.mockRejectedValue(new TRPCError({code}));
    await withServer(async origin=>{
      const response=await fetch(origin+photoPath,{redirect:"manual"});
      expect(response.status).toBe(code==="UNAUTHORIZED"?401:403);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).not.toBe("image/png");
      expect(Buffer.from(await response.arrayBuffer())).not.toEqual(photoBytes);
    });
  });
  it("nega foto sem MIME válido sem consultar armazenamento",async()=>{
    authorizePhoto();mocks.resolve.mockResolvedValue({kind:"profile_photo",...photo,contentType:"text/html"});
    await withServer(async origin=>{
      expect((await fetch(origin+photoPath)).status).toBe(409);
      expect(mocks.readPhoto).not.toHaveBeenCalled();
    });
  });
  it("preserva o redirecionamento exclusivo do logo público",async()=>{
    mocks.sign.mockResolvedValue("https://storage.example/logo");
    await withServer(async origin=>{
      const response=await fetch(origin+"/manus-storage/axe-sistemas-viking-mark_2bb3ebce.png",{redirect:"manual"});
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("https://storage.example/logo");
      expect(mocks.authenticate).not.toHaveBeenCalled();
    });
  });
  const evidence = { id: 12, incidentId: 1, fileName:"arquivo.pdf", contentType:"application/pdf", byteSize:5 };
  const authorize = () => {
    mocks.authenticate.mockResolvedValue({id:7});
    mocks.resolve.mockResolvedValue({kind:"incident_evidence",organizationId:10,incident:{id:1,assignedTeamId:3},evidence});
  };
  it("returns only the verified bytes, not the provider redirect", async () => {
    authorize();
    mocks.digest.mockResolvedValue("a".repeat(64));
    mocks.read.mockResolvedValue(Buffer.from("%PDF-"));
    await withServer(async origin => {
      const response=await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf",{redirect:"manual"});
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("%PDF-");
      expect(mocks.read).toHaveBeenCalledWith("incident-evidence/1/arquivo.pdf",{...evidence,digest:"a".repeat(64)});
      expect(mocks.revalidate).toHaveBeenCalledWith({storageKey:"incident-evidence/1/arquivo.pdf",session,actorUserId:7,organizationId:10,evidence,digest:"a".repeat(64)});
      expect(mocks.read.mock.invocationCallOrder[0]).toBeLessThan(mocks.revalidate.mock.invocationCallOrder[0]);
      expect(mocks.sign).not.toHaveBeenCalled();
      expect(mocks.requireTenant).toHaveBeenCalledWith({id:7}, {headers:{"x-organization-id":"10"}});
      expect(mocks.assertTeamScope).toHaveBeenCalledWith({id:7},3,"occurrences.view",10);
    });
  });
  it.each([
    {status:401,error:new TRPCError({code:"UNAUTHORIZED"})},
    {status:403,error:new TRPCError({code:"FORBIDDEN"})},
    {status:409,error:null},
  ])("withholds attachment and verified bytes when final authorization returns $status", async ({status,error}) => {
    authorize();
    mocks.digest.mockResolvedValue("a".repeat(64));
    mocks.read.mockResolvedValue(Buffer.from("%PDF-"));
    if (error) mocks.revalidate.mockRejectedValue(error);
    else mocks.revalidate.mockResolvedValue(false);
    await withServer(async origin => {
      const response = await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf",{redirect:"manual"});
      expect(response.status).toBe(status);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("%PDF-");
    });
  });
  it("rejects a conflicting active tenant without contacting the provider", async () => {
    authorize(); mocks.parseTenant.mockReturnValue(99);
    await withServer(async origin => {
      const response = await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf");
      expect(response.status).toBe(403);
      expect(mocks.digest).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    });
  });
  it("rejects a tenant not currently authorized before any storage I/O", async () => {
    authorize(); mocks.requireTenant.mockRejectedValue(new Error("denied"));
    await withServer(async origin => {
      expect((await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf")).status).toBe(403);
      expect(mocks.digest).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    });
  });
  it("requires organization-wide permission for unassigned incident evidence", async () => {
    authorize();
    mocks.resolve.mockResolvedValue({kind:"incident_evidence",organizationId:10,incident:{id:1,assignedTeamId:null},evidence});
    mocks.assertOrganizationPermission.mockRejectedValue(new Error("denied"));
    await withServer(async origin => {
      expect((await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf")).status).toBe(403);
      expect(mocks.assertOrganizationPermission).toHaveBeenCalledWith({id:7},"occurrences.view",10);
      expect(mocks.digest).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    });
  });
  it("does not contact storage when historical digest is unavailable",async()=>{
    authorize();mocks.digest.mockResolvedValue(null);
    await withServer(async origin=>{
      const response=await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf");
      expect(response.status).toBe(409);
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  });
  it("does not disclose provider failures or deliver unverified bytes",async()=>{
    authorize();mocks.digest.mockResolvedValue("a".repeat(64));
    mocks.read.mockRejectedValue(new Error("https://provider.example/?secret=synthetic"));
    await withServer(async origin=>{
      const response=await fetch(origin+"/manus-storage/incident-evidence/1/arquivo.pdf");
      expect(response.status).toBe(502);
      expect(await response.text()).toBe("Evidence download could not be verified");
      expect(response.headers.get("location")).toBeNull();
    });
  });
});
