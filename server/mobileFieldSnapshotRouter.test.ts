import {describe,it,expect,vi} from "vitest";
import {createMobileFieldSnapshotRouter} from "./mobileFieldSnapshotRouter";
import type {TrpcContext} from "./_core/context";
import {TRPCError} from "@trpc/server";
const agent={id:31,teamId:55,active:true,operationalRole:"agente"};
function setup(user:unknown=agent,enabled=true){
  const deps={enabled:()=>enabled,tenant:vi.fn(async()=>44),
    teamTenant:vi.fn(async()=>({id:55,organizationId:44})),
    permission:vi.fn(async()=>{}),
    read:vi.fn(async()=>({rows:[],total:0,activeCount:0}))};
  const caller=createMobileFieldSnapshotRouter(deps).createCaller({user,req:{headers:{"x-organization-id":"44"}},res:{}} as unknown as TrpcContext);
  return {caller,deps};
}
describe("F72 gated field snapshot route",()=>{
  it("derives scope from protected context and authorizes before and after query",async()=>{
    const {caller,deps}=setup();
    expect(await caller.snapshot()).toEqual({rows:[],total:0,activeCount:0});
    expect(deps.read).toHaveBeenCalledWith({userId:31,teamId:55,organizationId:44});
    expect(deps.permission).toHaveBeenCalledTimes(4);
    expect(deps.permission).toHaveBeenCalledWith(agent,55,"occurrences.transition",44);
  });
  it("is unavailable without explicit rollout",async()=>{
    const {caller,deps}=setup(agent,false);
    await expect(caller.snapshot()).rejects.toMatchObject({code:"NOT_FOUND"});
    expect(deps.read).not.toHaveBeenCalled();
  });
  it.each([null,{...agent,active:false},{...agent,teamId:null},{...agent,operationalRole:"administrador"}])("denies invalid identity",async user=>{
    const {caller,deps}=setup(user);
    await expect(caller.snapshot()).rejects.toThrow();
    expect(deps.read).not.toHaveBeenCalled();
  });
  it("denies a changed tenant or revoked permission before returning the read",async()=>{
    const first=setup();
    first.deps.tenant.mockResolvedValueOnce(44).mockResolvedValueOnce(99);
    await expect(first.caller.snapshot()).rejects.toMatchObject({code:"FORBIDDEN"});
    const second=setup();
    second.deps.permission.mockRejectedValueOnce(new TRPCError({code:"FORBIDDEN"}));
    await expect(second.caller.snapshot()).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(second.deps.read).not.toHaveBeenCalled();
  });
});
