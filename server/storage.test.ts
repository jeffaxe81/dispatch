import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storageGetSignedUrl, storagePut, storagePutReservedIncidentEvidence, storagePutReservedProfilePhoto } from "./storage";

beforeEach(() => {
  vi.stubEnv("BUILT_IN_FORGE_UPLOAD_ORIGINS", "https://storage.test");
  vi.stubEnv("BUILT_IN_FORGE_DOWNLOAD_ORIGINS", "https://storage.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("armazenamento gerenciado simulado", () => {
  it("obtém URL de upload, envia o arquivo e mantém a URL interna", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ url: "https://storage.test/upload" }),
      })
      .mockResolvedValueOnce({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    const result = await storagePut(
      "profile-photos/9/avatar.png",
      Buffer.from("imagem"),
      "image/png",
    );

    expect(result.url).toMatch(
      /^\/manus-storage\/profile-photos\/9\/avatar_[a-f0-9]{8}\.png$/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const presignRequest = fetchMock.mock.calls[0]?.[0] as URL;
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", cache: "no-store" });
    expect(presignRequest.pathname).toContain("/v1/storage/presign/put");
    expect(presignRequest.searchParams.get("path")).toBe(result.key);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://storage.test/upload");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "PUT",
      redirect: "error",
      cache: "no-store",
      headers: { "Content-Type": "image/png" },
    });
  });

  it("obtém URL temporária para o proxy autorizado de download", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ url: "https://storage.test/signed-object" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      storageGetSignedUrl("incident-evidence/1/foto.jpg"),
    ).resolves.toBe("https://storage.test/signed-object");

    const request = fetchMock.mock.calls[0]?.[0] as URL;
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", cache: "no-store" });
    expect(request.pathname).toContain("/v1/storage/presign/get");
    expect(request.searchParams.get("path")).toBe(
      "incident-evidence/1/foto.jpg",
    );
  });
});

describe("signed storage URLs fail closed", () => {
  const uuid = "12345678-1234-4abc-8def-1234567890ab";
  const evidence = "incident-evidence/42/17/" + uuid + "-private.pdf";
  const photo = "profile-photos/9/" + uuid + ".png";
  const bytes = Buffer.from("synthetic");

  it.each([
    "https://unknown.test/upload",
    "http://storage.test/upload",
    "https://storage.test.evil.test/upload",
    "https://storage.test:444/upload",
    "https://user:password@storage.test/upload",
    "https://storage.test/upload#fragment",
    "https://127.0.0.1/upload",
    "javascript:alert(1)",
    "/relative",
    null,
    123,
  ])("rejects unsafe presign target %s without sending evidence bytes", async url => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ url }) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedIncidentEvidence(evidence, bytes, "application/pdf")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not grant upload permission to a download-only origin", async () => {
    vi.stubEnv("BUILT_IN_FORGE_UPLOAD_ORIGINS", "");
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ url: "https://storage.test/upload" }) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedProfilePhoto(photo, bytes, "image/png", new AbortController().signal)).rejects.toThrow(/Unapproved storage upload origin/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts the configured Forge origin without an additional upload allowlist", async () => {
    vi.stubEnv("BUILT_IN_FORGE_UPLOAD_ORIGINS", "");
    const signal = new AbortController().signal;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ url: "https://forge.test/object?synthetic=signature" }) })
      .mockResolvedValueOnce({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedProfilePhoto(photo, bytes, "image/png", signal))
      .resolves.toEqual({key: photo, url: "/manus-storage/" + photo});
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({signal, redirect:"error"});
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({signal, redirect:"error"});
    expect(fetchMock.mock.calls[1]?.[1].headers).not.toHaveProperty("Authorization");
  });

  it.each(["presign", "PUT"])("does not follow a redirect during %s", async phase => {
    const redirect = new Response(null, { status: 307, headers: { Location:"https://unknown.test/object" } });
    const fetchMock = vi.fn();
    if (phase === "PUT")
      fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({url:"https://storage.test/upload"})});
    fetchMock.mockResolvedValueOnce(redirect);
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedIncidentEvidence(evidence, bytes, "application/pdf")).rejects.toThrow(/307/);
    expect(fetchMock).toHaveBeenCalledTimes(phase === "PUT" ? 2 : 1);
    for (const call of fetchMock.mock.calls) expect(call[1]).toMatchObject({redirect:"error"});
  });

  it("rejects unapproved signed download URLs before a public redirect can be issued", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({url:"https://unknown.test/public-logo"})});
    vi.stubGlobal("fetch", fetchMock);
    await expect(storageGetSignedUrl("axe-sistemas-viking-mark_2bb3ebce.png")).rejects.toThrow(/Unapproved storage download origin/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a wildcard upload origin", async () => {
    vi.stubEnv("BUILT_IN_FORGE_UPLOAD_ORIGINS", "https://*.test");
    const fetchMock = vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({url:"https://forge.test/upload"})});
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedIncidentEvidence(evidence, bytes, "application/pdf")).rejects.toThrow(/Invalid storage origin configuration/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not include arbitrary provider response bodies in errors", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("synthetic-private-response", { status:503 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(storagePutReservedIncidentEvidence(evidence, bytes, "application/pdf")).rejects.toThrow(/^Storage presign failed \(503\)$/);
  });
});
