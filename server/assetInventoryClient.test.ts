import { describe, expect, it, vi } from "vitest";
import { createAssetInventoryClient } from "./assetInventoryClient";
import { createServer, type RequestListener, type Server } from "node:http";
import { once } from "node:events";

const identity={tenantId:"tenant-a",userId:"user-dispatch",correlationId:"corr-dispatch-assets-0001"};

describe("M13 AssetInventoryClient",()=>{
  it("propagates tenant and correlation on search",async()=>{
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({items:[{id:"asset-1",code:"P-1",name:"Poste",assetType:"poste",status:"ativo"}],page:1,pageSize:25,total:1,totalPages:1}),{status:200,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({baseUrl:"http://motor:3000",fetcher,timeoutMs:1000});
    const result=await client.search(identity,{query:"P-1"});
    expect(result.total).toBe(1);
    const[,init]=fetcher.mock.calls[0]!;
    expect(new Headers(init?.headers).get("x-tenant-id")).toBe("tenant-a");
    expect(new Headers(init?.headers).get("x-correlation-id")).toBe(identity.correlationId);
  });

  it("fails in a controlled way on timeout",async()=>{
    const fetcher=vi.fn((_url: string | URL | Request,_init?:RequestInit)=>new Promise<Response>(()=>{}));
    const client=createAssetInventoryClient({baseUrl:"http://motor:3000",fetcher,timeoutMs:10});
    await expect(client.getById(identity,"asset-1")).rejects.toMatchObject({code:"asset_inventory.unavailable",retryable:true});
  });

  it("links a dispatch reference through the Motor REST contract",async()=>{
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({id:"ref-1",assetId:"asset-1",referenceType:"occurrence",referenceId:"occ-42",source:"dispatch",idempotencyKey:"tenant-a:occ-42"}),{status:201,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({baseUrl:"http://motor:3000",fetcher,timeoutMs:1000});
    const linked=await client.linkDispatchReference(identity,"asset-1",{referenceType:"occurrence",referenceId:"occ-42",idempotencyKey:"tenant-a:occ-42"});
    expect(linked.id).toBe("ref-1");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("queries the asset location through the versioned REST contract",async()=>{
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({tenantId:"tenant-a",assetId:"asset-1",latitude:-27.59,longitude:-48.55,source:"field"}),{status:200,headers:{"content-type":"application/json"}}));
    const client=createAssetInventoryClient({baseUrl:"http://motor:3000",fetcher,timeoutMs:1000});
    const location=await client.getLocation(identity,"asset-1");
    expect(location).toMatchObject({assetId:"asset-1",latitude:-27.59,longitude:-48.55});
    expect(String(fetcher.mock.calls[0]![0])).toBe("http://motor:3000/api/v1/assets/asset-1/location");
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
          res.end('{"id":"direct"}');
          return;
        }
        res.statusCode = req.method === "POST" ? 307 : 302;
        res.setHeader("location", destination.url + "/target");
        res.end();
      });
      try {
        const client = createAssetInventoryClient({ baseUrl: source.url, timeoutMs: 1000 });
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
    const client = createAssetInventoryClient({ baseUrl: "http://motor:3000", fetcher, timeoutMs: 20 });
    await expect(client.getById(identity, "asset-1")).rejects.toMatchObject({
      code: "asset_inventory.unavailable", retryable: true,
    });
    expect(signal?.aborted).toBe(true);
  }, 1000);

  it("rejects URL dot segments before network I/O in every asset-specific operation", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("{}"));
    const client = createAssetInventoryClient({ baseUrl: "http://motor:3000", fetcher });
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
