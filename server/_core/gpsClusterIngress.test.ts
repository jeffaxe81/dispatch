import {describe,expect,it,vi} from "vitest";
import {createGpsClusterAdmission,GPS_CLUSTER_INGRESS_POLICY} from "./gpsClusterIngress";

describe("shared GPS pre-auth admission",()=>{
  it("amortizes DB reservations and charges individual operations",async()=>{
    const reserve=vi.fn(async (requested:number)=>({granted:requested,remainingMs:60_000}));
    const admit=createGpsClusterAdmission(reserve,()=>0);
    expect((await admit(5)).status).toBe(200);
    expect((await admit(59)).status).toBe(200);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect((await admit(1)).status).toBe(200);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenLastCalledWith(64);
  });
  it("does not overspend a partial shared grant or re-query an exhausted window",async()=>{
    let now=0;
    const reserve=vi.fn(async()=>({granted:3,remainingMs:1000}));
    const admit=createGpsClusterAdmission(reserve,()=>now);
    expect((await admit(4)).status).toBe(429);
    expect((await admit(2)).status).toBe(200);
    expect((await admit(1)).status).toBe(200);
    expect((await admit(1)).status).toBe(429);
    expect(reserve).toHaveBeenCalledTimes(1);
    now=1000;
    expect((await admit(1)).status).toBe(200);
    expect(reserve).toHaveBeenCalledTimes(2);
  });
  it("bounds waiters, shares one DB request and never allocates the same grant twice",async()=>{
    let finish!:(value:{granted:number;remainingMs:number})=>void;
    const reserve=vi.fn(()=>new Promise<{granted:number;remainingMs:number}>(resolve=>{finish=resolve;}));
    const admit=createGpsClusterAdmission(reserve,()=>0);
    const requests=Array.from({length:GPS_CLUSTER_INGRESS_POLICY.maxWaiters},()=>admit(1));
    expect((await admit(1)).status).toBe(429);
    await Promise.resolve(); // reservation starts in a microtask
    expect(reserve).toHaveBeenCalledTimes(1);
    finish({granted:64,remainingMs:60_000});
    const decisions=await Promise.all(requests);
    expect(decisions.filter(d=>d.status===200)).toHaveLength(64);
    expect(decisions.filter(d=>d.status===429)).toHaveLength(64);
  });
  it("discards late reservations and fails closed with short DB-error backoff",async()=>{
    let now=0;
    const reserve=vi.fn(async(requested:number)=>{
      now+=150;
      return {granted:requested,remainingMs:100};
    });
    const admit=createGpsClusterAdmission(reserve,()=>now);
    expect((await admit(1)).status).toBe(429);
    reserve.mockRejectedValueOnce(Error("DB unavailable"));
    expect((await admit(1)).status).toBe(503);
    expect((await admit(1)).status).toBe(503);
    expect(reserve).toHaveBeenCalledTimes(2);
    now+=1000;
    reserve.mockResolvedValueOnce({granted:64,remainingMs:5000});
    expect((await admit(1)).status).toBe(200);
  });
  it("times out attached requests, never overlaps a stalled reservation, and forfeits a late grant",async()=>{
    let now=0;
    let finish!:(value:{granted:number;remainingMs:number})=>void;
    const reserve=vi.fn((requested:number)=>Promise.resolve({granted:requested,remainingMs:60_000}));
    reserve.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const admit=createGpsClusterAdmission(reserve,()=>now,20);
    const decisions=await Promise.all([admit(1),admit(1)]);
    expect(decisions.map(d=>d.status)).toEqual([503,503]);
    now=2000; // even after backoff, an unresolved DB call cannot be replaced
    expect((await admit(1)).status).toBe(503);
    expect(reserve).toHaveBeenCalledTimes(1);
    finish({granted:64,remainingMs:60_000});
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect((await admit(1)).status).toBe(200);
    expect(reserve).toHaveBeenCalledTimes(2); // old grant was never used
  });
});
