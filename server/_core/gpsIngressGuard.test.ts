import {describe,expect,it,vi} from "vitest";
import express from "express";
import type {Request,Response,NextFunction} from "express";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import {createGpsIngressGuard,gpsIngressPaths,gpsOnlyJsonParser,GPS_ONLY_JSON_LIMIT_BYTES} from "./gpsIngressGuard";
const policy={windowMs:60_000,sourceLimit:3,globalLimit:7,maxSources:2};
function call(guard:ReturnType<typeof createGpsIngressGuard>,path:string,ip:string,cookie=""){
  const status=vi.fn().mockReturnThis(),json=vi.fn(),setHeader=vi.fn(),next=vi.fn();
  guard({path,ip,socket:{remoteAddress:ip},headers:{cookie,"x-forwarded-for":"203.0.113.200"}} as unknown as Request,
    {status,json,setHeader} as unknown as Response,next as NextFunction);
  return {allowed:next.mock.calls.length===1,status:status.mock.calls[0]?.[0],setHeader};
}
describe("GPS pre-authentication ingress",()=>{
  it("counts direct and encoded GPS batch procedures but leaves unrelated operations alone",()=>{
    expect(gpsIngressPaths("/teams.recordLocation")).toEqual({gps:1,total:1});
    expect(gpsIngressPaths("/teams%2ErecordLocation%2Cteams.recordLocation,incidents.list")).toEqual({gps:2,total:3});
    expect(gpsIngressPaths("/incidents.list,teams.recordLocationOther")).toEqual({gps:0,total:2});
  });
  it("charges every operation and refuses forged-cookie retries before context; renews on monotonic time",()=>{
    let clock=1;const guard=createGpsIngressGuard(policy,()=>clock);
    expect(call(guard,"/teams.recordLocation,teams.recordLocation","192.0.2.1").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","::ffff:192.0.2.1","forged=one").allowed).toBe(true);
    const refused=call(guard,"/teams.recordLocation","192.0.2.1","forged=two");
    expect(refused.status).toBe(429);
    expect(refused.setHeader).toHaveBeenCalledWith("Retry-After","60");
    expect(refused.setHeader).toHaveBeenCalledWith("Cache-Control","no-store");
    expect(call(guard,"/incidents.transition","192.0.2.1").allowed).toBe(true);
    clock+=60_000;
    expect(call(guard,"/teams.recordLocation","192.0.2.1").allowed).toBe(true);
  });
  it("shares IPv6 /64 capacity and never evicts tracked sources",()=>{
    const guard=createGpsIngressGuard(policy,()=>1);
    expect(call(guard,"/teams.recordLocation,teams.recordLocation","2001:db8:1:2::1").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","2001:0db8:0001:0002::2").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","2001:db8:1:2::3").status).toBe(429);
    expect(call(guard,"/teams.recordLocation","192.0.2.2").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation,teams.recordLocation,teams.recordLocation","192.0.2.3").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.4").status).toBe(429);
    expect(call(guard,"/teams.recordLocation","2001:db8:1:2::1").status).toBe(429);
    expect(call(guard,"/auth.me","192.0.2.4").allowed).toBe(true);
  });
  it("bounds untracked sources using one overflow budget without evicting tracked sources",()=>{
    const guard=createGpsIngressGuard({...policy,sourceLimit:2,globalLimit:20,maxSources:1},()=>1);
    expect(call(guard,"/teams.recordLocation","192.0.2.1").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.2").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.3").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.4").status).toBe(429);
    expect(call(guard,"/teams.recordLocation","192.0.2.1").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.1").status).toBe(429);
  });
  it("enforces the global procedure budget even for distinct addresses",()=>{
    const guard=createGpsIngressGuard({...policy,globalLimit:4,maxSources:5},()=>1);
    expect(call(guard,"/teams.recordLocation,teams.recordLocation,teams.recordLocation","192.0.2.1").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.2").allowed).toBe(true);
    expect(call(guard,"/teams.recordLocation","192.0.2.3").status).toBe(429);
  });
  it("uses the real HTTP middleware before parsers, ignores spoofed forwarding, and keeps other routes usable",async()=>{
    const app=express();app.set("trust proxy",false);
    const guard=createGpsIngressGuard({...policy,sourceLimit:1},()=>1);
    let reached=0;
    app.use("/api/trpc",guard,gpsOnlyJsonParser(express.json({limit:GPS_ONLY_JSON_LIMIT_BYTES})));
    app.use(express.json({limit:"12mb"}));
    app.use("/api/trpc",(_req,res)=>{reached++;res.sendStatus(204);});
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Missing test port");
    const base="http://127.0.0.1:"+address.port+"/api/trpc/";
    const post=(path:string,body:string,ip:string)=>fetch(base+path,{method:"POST",body,
      headers:{"content-type":"application/json","x-forwarded-for":ip}});
    try{
      expect((await post("teams.recordLocation","{}","192.0.2.10")).status).toBe(204);
      // A malformed body would otherwise fail in the parser with 400.
      const blocked=await post("teams.recordLocation","{","192.0.2.11");
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("retry-after")).toBe("60");
      expect((await post("incidents.transition","{}","192.0.2.11")).status).toBe(204);
      expect(reached).toBe(2);
    }finally{
      server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    }
  });
  it("bounds GPS-only parser input without changing unrelated and mixed batch parser limits",async()=>{
    const app=express();
    app.use("/api/trpc",gpsOnlyJsonParser(express.json({limit:GPS_ONLY_JSON_LIMIT_BYTES})));
    app.use(express.json({limit:"12mb"}));
    app.use("/api/trpc",(_req,res)=>res.sendStatus(204));
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Missing test port");
    const base="http://127.0.0.1:"+address.port+"/api/trpc/";
    const large=JSON.stringify({padding:"x".repeat(GPS_ONLY_JSON_LIMIT_BYTES)});
    const post=(path:string)=>fetch(base+path,{method:"POST",body:large,headers:{"content-type":"application/json"}});
    try{
      const rejected=await post("teams.recordLocation");expect(rejected.status).toBe(413);await rejected.text();
      expect((await post("incidents.create")).status).toBe(204);
      expect((await post("teams.recordLocation,incidents.create")).status).toBe(204);
    }finally{
      server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    }
  });
  it("registers the same guard before the parser in the application and real R004 probe",()=>{
    const main=readFileSync(new URL("./index.ts",import.meta.url),"utf8");
    const probe=readFileSync(new URL("../test/r004HttpProbe.ts",import.meta.url),"utf8");
    expect(main.indexOf('app.use("/api/trpc", createGpsIngressGuard()')).toBeGreaterThanOrEqual(0);
    expect(main.indexOf('app.use("/api/trpc", createGpsIngressGuard()')).toBeLessThan(main.indexOf('app.use(express.json({ limit: "12mb" }))'));
    expect(probe).toContain('app.use("/api/trpc", createGpsIngressGuard(),');
    const client=readFileSync(new URL("../../client/src/main.tsx",import.meta.url),"utf8");
    expect(client).toContain('condition: op => op.path === "teams.recordLocation"');
  });
});
