import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { createDispatchOutboxRouter, DISPATCH_OUTBOX_ROUTE, parseDispatchOutboxCredentials, registerDispatchOutboxIngress } from "./assetInventoryOutboxIngress";
import type { AssetInventoryEventResult } from "./assetInventoryEventConsumer";

const a=randomBytes(32).toString("base64url"), b=randomBytes(32).toString("base64url");
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const raw=JSON.stringify([{tenantId:"22",tokenSha256:digest(a)},{tenantId:"23",tokenSha256:digest(b)}]);
const event={eventId:"evt-1",eventType:"asset.created",eventVersion:"1",tenantId:"22",assetId:"asset-1",assetVersion:1,
  correlationId:"corr-outbox-lab",occurredAt:"2026-12-22T00:00:00.000Z",payload:{assetId:"asset-1",version:1}};
const body=JSON.stringify(event);
async function withApp(consume:Parameters<typeof createDispatchOutboxRouter>[1]["consume"],fn:(url:string)=>Promise<void>) {
  const app=express();
  app.use(createDispatchOutboxRouter(parseDispatchOutboxCredentials(raw),{consume}));
  const srv=createServer(app);
  await new Promise<void>(resolve=>srv.listen(0,"127.0.0.1",resolve));
  const addr=srv.address();if(!addr||typeof addr==="string")throw new Error();
  try{await fn("http://127.0.0.1:"+addr.port+DISPATCH_OUTBOX_ROUTE);}
  finally{srv.closeAllConnections();await new Promise<void>(resolve=>srv.close(()=>resolve()));}
}
const send=(url:string,token:string|undefined,payload=body)=>fetch(url,{method:"POST",headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},body:payload});
describe("Dispatch authenticates Outbox before durable consumer",()=>{
  it("denies missing, invalid, foreign tenant and malformed envelopes before the consumer",async()=>{
    const consume=vi.fn(async()=>({status:"processed",eventId:event.eventId} as const));
    await withApp(consume,async url=>{
      expect((await send(url,undefined)).status).toBe(401);
      expect((await send(url,"x".repeat(43))).status).toBe(401);
      expect((await send(url,b)).status).toBe(403);
      expect((await send(url,a,"{")).status).toBe(400);
      expect((await send(url,a,JSON.stringify({...event,tenantId:"23"}))).status).toBe(403);
      expect((await send(url,a,JSON.stringify({...event,payload:{version:2}}))).status).toBe(400);
      expect(consume).not.toHaveBeenCalled();
    });
  });
  it("waits for the consumer and binds receipt to exact JSON bytes",async()=>{
    let release!:(r:AssetInventoryEventResult)=>void;
    let entered!:()=>void;
    const arrival=new Promise<void>(r=>{entered=r;});
    const consume=vi.fn(()=>{entered();return new Promise<AssetInventoryEventResult>(r=>{release=r;});});
    await withApp(consume,async url=>{
      let done=false;
      const response=send(url,a).then(r=>{done=true;return r;});
      await arrival;expect(done).toBe(false);
      release({status:"processed",eventId:event.eventId});
      const result=await response;
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ackVersion:"1",receipt:"durable",tenantId:"22",eventId:event.eventId,bodySha256:digest(body),status:"processed"});
    });
  });
  it.each([["asset_event.conflict",409],["asset_event.unsupported_version",422],["asset_event.reconciliation_required",503],["other",503]])(
    "never ACKs consumer errors %s",async(code,status)=>{
      await withApp(async()=>{throw Object.assign(new Error("private"),{code});},async url=>{
        const response=await send(url,a);
        expect(response.status).toBe(status);expect(await response.json()).not.toHaveProperty("receipt");
      });
    });
  it("refuses shared credentials, legacy ingress, production and memory fallback",()=>{
    expect(()=>parseDispatchOutboxCredentials(JSON.stringify([{tenantId:"22",tokenSha256:digest(a)},{tenantId:"23",tokenSha256:digest(a)}]))).toThrow();
    expect(()=>parseDispatchOutboxCredentials(JSON.stringify([{tenantId:"22",tokenSha256:a}]))).toThrow();
    const options={enabled:true,isProduction:false,legacyEnabled:false,credentialsJson:raw,mysqlUrl:""};
    expect(registerDispatchOutboxIngress(express(),{...options,enabled:false})).toBeUndefined();
    expect(()=>registerDispatchOutboxIngress(express(),{...options,isProduction:true})).toThrow();
    expect(()=>registerDispatchOutboxIngress(express(),{...options,legacyEnabled:true})).toThrow();
    expect(()=>registerDispatchOutboxIngress(express(),options)).toThrow();
  });
});
