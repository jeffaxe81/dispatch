import { describe, expect, it, vi } from "vitest";
import { createAssetInventoryClient } from "./assetInventoryClient";
import { createServer, type RequestListener, type Server } from "node:http";
import { once } from "node:events";

const identity={tenantId:"tenant-a",userId:"user-dispatch",correlationId:"corr-dispatch-assets-0001"};
const credentials = new Map([[identity.tenantId, "A".repeat(43)]]);
const summary = { tenantId: identity.tenantId, id: "asset-1", code: "P-1", name: "Poste", assetType: "poste", status: "ativo" };
const location = { tenantId: identity.tenantId, assetId: summary.id, latitude: -27.59, longitude: -48.55, source: "field" };
const referenceInput = { referenceType: "occurrence", referenceId: "occ-42", idempotencyKey: "tenant-a:occurrence:occ-42" } as const;
const reference = { tenantId: identity.tenantId, id: "ref-1", assetId: summary.id, source: "dispatch", ...referenceInput };
const invalid = { code: "asset_inventory.invalid_response", retryable: false, status: 502 };
function responseClient(payload: unknown) {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } }));
  return { client: createAssetInventoryClient({ credentials, baseUrl: "https://motor:3000", fetcher }), fetcher };
}

describe("M13 AssetInventoryClient",()=>{
  it("propagates tenant and correlation on search",async()=>{
    const fetcher=vi.fn(async(_url: string | URL | Request, _init?: RequestInit)=>new Response(JSON.stringify({items:[summary],page:1,pageSize:25,total:1,totalPages:1}),{status:200,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({ credentials,baseUrl:"https://motor:3000",fetcher,timeoutMs:1000});
    const result=await client.search(identity,{query:"P-1"});
    expect(result.total).toBe(1);
    const[,init]=fetcher.mock.calls[0]!;
    expect(new Headers(init?.headers).get("x-inventory-expected-tenant")).toBe("tenant-a");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + credentials.get(identity.tenantId));
    expect(new Headers(init?.headers).has("x-user-id")).toBe(false);
    expect(new Headers(init?.headers).get("x-correlation-id")).toBe(identity.correlationId);
  });

  it("fails in a controlled way on timeout",async()=>{
    const fetcher=vi.fn((_url: string | URL | Request,_init?:RequestInit)=>new Promise<Response>(()=>{}));
    const client=createAssetInventoryClient({ credentials,baseUrl:"https://motor:3000",fetcher,timeoutMs:10});
    await expect(client.getById(identity,"asset-1")).rejects.toMatchObject({code:"asset_inventory.unavailable",retryable:true});
  });

  it("links a dispatch reference through the Motor REST contract",async()=>{
    const fetcher=vi.fn(async(_url: string | URL | Request, _init?: RequestInit)=>new Response(JSON.stringify({...reference,idempotencyKey:"tenant-a:occ-42"}),{status:201,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({ credentials,baseUrl:"https://motor:3000",fetcher,timeoutMs:1000});
    const linked=await client.linkDispatchReference(identity,"asset-1",{referenceType:"occurrence",referenceId:"occ-42",idempotencyKey:"tenant-a:occ-42"});
    expect(linked.id).toBe("ref-1");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("queries the asset location through the versioned REST contract",async()=>{
    const fetcher=vi.fn(async(_url: string | URL | Request, _init?: RequestInit)=>new Response(JSON.stringify({tenantId:"tenant-a",assetId:"asset-1",latitude:-27.59,longitude:-48.55,source:"field"}),{status:200,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({ credentials,baseUrl:"https://motor:3000",fetcher,timeoutMs:1000});
    const location=await client.getLocation(identity,"asset-1");
    expect(location).toMatchObject({assetId:"asset-1",latitude:-27.59,longitude:-48.55});
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://motor:3000/api/v1/assets/asset-1/location");
  });
});

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address unavailable");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function closeFixture(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

describe("Asset Inventory outbound transport boundaries", () => {
  it("rejects 302 GET and 307 POST without forwarding identity or the link body", async () => {
    let destinationHits = 0;
    const destination = await listen((_req, res) => {
      destinationHits++;
      res.setHeader("content-type", "application/json");
      res.end('{"id":"unexpected"}');
    });
    try {
      const source = await listen((req, res) => {
        if (req.url?.endsWith("/direct")) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ...summary, id: "direct" }));
          return;
        }
        res.statusCode = req.method === "POST" ? 307 : 302;
        res.setHeader("location", destination.url + "/target");
        res.end();
      });
      try {
        const client = createAssetInventoryClient({ credentials, baseUrl: source.url, timeoutMs: 1000 });
        await expect(client.getById(identity, "direct")).resolves.toMatchObject({ id: "direct" });
        await expect(client.getById(identity, "asset-1")).rejects.toMatchObject({
          code: "asset_inventory.request_failed", status: 302, retryable: false,
        });
        await expect(client.linkDispatchReference(identity, "asset-1", {
          referenceType: "occurrence", referenceId: "fixture-1", idempotencyKey: "fixture-key",
        })).rejects.toMatchObject({
          code: "asset_inventory.request_failed", status: 307, retryable: false,
        });
        expect(destinationHits).toBe(0);
      } finally { await closeFixture(source.server); }
    } finally { await closeFixture(destination.server); }
  });

  it("applies the deadline to JSON consumption even when a response ignores abort", async () => {
    let signal: AbortSignal | null | undefined;
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal;
      return new Response(new ReadableStream({ start() { /* deliberately never closes */ } }));
    });
    const client = createAssetInventoryClient({ credentials, baseUrl: "https://motor:3000", fetcher, timeoutMs: 20 });
    await expect(client.getById(identity, "asset-1")).rejects.toMatchObject({
      code: "asset_inventory.unavailable", retryable: true,
    });
    expect(signal?.aborted).toBe(true);
  }, 1000);

  it("rejects URL dot segments before network I/O in every asset-specific operation", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ ...summary, id: "asset/one" })));
    const client = createAssetInventoryClient({ credentials, baseUrl: "https://motor:3000", fetcher });
    for (const assetId of [".", ".."]) {
      await expect(client.getById(identity, assetId)).rejects.toMatchObject({ code: "asset_inventory.request_failed", status: 400 });
      await expect(client.getLocation(identity, assetId)).rejects.toMatchObject({ code: "asset_inventory.request_failed", status: 400 });
      await expect(client.linkDispatchReference(identity, assetId, {
        referenceType: "occurrence", referenceId: "fixture-1", idempotencyKey: "fixture-key",
      })).rejects.toMatchObject({ code: "asset_inventory.request_failed", status: 400 });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await client.getById(identity, "asset/one");
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("/api/v1/assets/asset%2Fone");
  });
});


describe("Asset Inventory response identity and command acknowledgement", () => {
  it.each([
    { ...summary, tenantId: "tenant-b" },
    { ...summary, tenantId: undefined },
    { ...summary, id: "asset-2" },
    { ...summary, name: { internal: "private" } },
    null,
  ])("rejects invalid or mismatched detail %#", async payload => {
    const { client } = responseClient(payload);
    await expect(client.getById(identity, summary.id)).rejects.toMatchObject(invalid);
  });

  it("projects the asset summary without unrelated provider fields or unverified coordinates", async () => {
    const { client } = responseClient({ ...summary, technicalData: { internal: true }, latitude: 12, longitude: 34 });
    await expect(client.getById(identity, summary.id)).resolves.toEqual(summary);
  });

  it.each([
    { items: [summary, { ...summary, id: "asset-2", tenantId: "tenant-b" }], page: 1, pageSize: 2, total: 2, totalPages: 1 },
    { items: [{ ...summary, tenantId: undefined }], page: 1, pageSize: 2, total: 1, totalPages: 1 },
    { items: [summary], page: 2, pageSize: 2, total: 1, totalPages: 1 },
    { items: [summary], page: 1, pageSize: 2, total: 1, totalPages: 99 },
    { items: "invalid", page: 1, pageSize: 2, total: 0, totalPages: 0 },
  ])("rejects the entire invalid search page %#", async payload => {
    const { client } = responseClient(payload);
    await expect(client.search(identity, { page: 1, pageSize: 2 })).rejects.toMatchObject(invalid);
  });

  it("accepts a valid empty page", async () => {
    const empty = { items: [], page: 1, pageSize: 2, total: 0, totalPages: 0 };
    await expect(responseClient(empty).client.search(identity, { page: 1, pageSize: 2 })).resolves.toEqual(empty);
  });

  it.each([
    { ...location, tenantId: "tenant-b" },
    { ...location, assetId: "asset-2" },
    { ...location, latitude: 91 },
    { ...location, longitude: -181 },
    { ...location, latitude: "0" },
    { ...location, longitude: null },
  ])("rejects mismatched or invalid geography %#", async payload => {
    await expect(responseClient(payload).client.getLocation(identity, summary.id)).rejects.toMatchObject(invalid);
  });

  it.each([
    { ...reference, tenantId: "tenant-b" },
    { ...reference, assetId: "asset-2" },
    { ...reference, referenceType: "order" },
    { ...reference, referenceId: "occ-43" },
    { ...reference, idempotencyKey: "other-key" },
    { ...reference, source: "other" },
    { ...reference, id: "" },
  ])("rejects a mismatched command acknowledgement without automatic replay %#", async payload => {
    const { client, fetcher } = responseClient(payload);
    await expect(client.linkDispatchReference(identity, summary.id, referenceInput)).rejects.toMatchObject(invalid);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed JSON without revealing provider contents", async () => {
    const client = createAssetInventoryClient({ credentials, baseUrl: "https://motor:3000", fetcher: async () => new Response('{"private":"fixture"') });
    await expect(client.getById(identity, summary.id)).rejects.toMatchObject({
      ...invalid, message: "Asset Inventory returned an invalid response",
    });
  });

  it("retains the same idempotency key on explicit replay and distinct assets", async () => {
    // Simulates the Motor repository's documented tenant + asset + key uniqueness.
    const persisted = new Map<string, Record<string, unknown>>();
    let loseFirstResponse = true;
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const assetId = decodeURIComponent(new URL(String(url)).pathname.split("/")[4]!);
      const tenantId = new Headers(init?.headers).get("x-inventory-expected-tenant")!;
      const input = JSON.parse(String(init?.body)) as typeof referenceInput & { source: string };
      const key = JSON.stringify([tenantId, assetId, input.idempotencyKey]);
      let row = persisted.get(key);
      if (!row) {
        row = { id: "ref-" + (persisted.size + 1), tenantId, assetId, ...input };
        persisted.set(key, row);
      }
      if (loseFirstResponse) { loseFirstResponse = false; throw new TypeError("connection lost"); }
      return new Response(JSON.stringify(row), { status: 201 });
    });
    const client = createAssetInventoryClient({ credentials, baseUrl: "https://motor:3000", fetcher });
    await expect(client.linkDispatchReference(identity, "asset-1", referenceInput)).rejects.toMatchObject({ code: "asset_inventory.unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(client.linkDispatchReference(identity, "asset-1", referenceInput)).resolves.toMatchObject({ id: "ref-1", assetId: "asset-1" });
    await expect(client.linkDispatchReference(identity, "asset-2", referenceInput)).resolves.toMatchObject({ id: "ref-2", assetId: "asset-2" });
    expect(persisted.size).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
