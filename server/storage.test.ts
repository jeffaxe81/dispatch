import { afterEach, describe, expect, it, vi } from "vitest";
import { storageGet, storageGetSignedUrl, storagePut } from "./storage";

afterEach(() => {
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
    expect(presignRequest.pathname).toContain("/v1/storage/presign/put");
    expect(presignRequest.searchParams.get("path")).toBe(result.key);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://storage.test/upload");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "PUT",
      headers: { "Content-Type": "image/png" },
    });
  });

  it("adiciona o sufixo ao arquivo sem extensão dentro de uma pasta com ponto", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ url: "https://storage.test/upload" }),
    }).mockResolvedValueOnce({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    const result = await storagePut("archive.v2/receipt", "test");

    expect(result.key).toMatch(/^archive\.v2\/receipt_[a-f0-9]{8}$/);
    expect(fetchMock.mock.calls[0]?.[0].searchParams.get("path")).toBe(result.key);
  });

  it("preserva a chave original e codifica caracteres de URL no link interno", async () => {
    const key = "archive.v2/ação #1?.png";
    await expect(storageGet(key)).resolves.toEqual({
      key,
      url: "/manus-storage/archive.v2/a%C3%A7%C3%A3o%20%231%3F.png",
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
    expect(request.pathname).toContain("/v1/storage/presign/get");
    expect(request.searchParams.get("path")).toBe(
      "incident-evidence/1/foto.jpg",
    );
  });
});
