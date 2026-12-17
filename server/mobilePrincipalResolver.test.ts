import {describe,it,expect,vi} from "vitest";
import {resolveMobileLabFieldAccess,resolveMobileLabPrincipal,type MobilePrincipalDependencies} from "./mobilePrincipalResolver";

const identity={id:31,openId:"lab-agent",role:"user" as const,operationalRole:"agente" as const,teamId:55,active:true};
const deviceId="DEVICE_TEST_UUID_ABC_12345";
function fixture():MobilePrincipalDependencies{
  return {readUser:vi.fn(async()=>identity),authorizedTenants:vi.fn(async()=>[{id:44}]),
    teamTenant:vi.fn(async()=>({id:55,organizationId:44})),teamPermission:vi.fn(async()=>{})};
}
describe("candidate DB-derived native principal",()=>{
  it("derives team and authorization from the trusted user's current data",async()=>{
    const deps=fixture();
    expect(await resolveMobileLabPrincipal(31,44,deviceId,deps)).toEqual({
      userId:31,organizationId:44,teamId:55,deviceId,userActive:true,role:"agente",
      serverAuthorizesOrganization:true,serverAuthorizesTeam:true});
    expect(deps.teamPermission).toHaveBeenCalledWith(identity,55,"occurrences.view",44);
  });
  it.each([undefined,{...identity,active:false},{...identity,id:99},
    {...identity,operationalRole:"administrador" as const},{...identity,teamId:null}])(
    "denies missing or mismatched identity",async(user)=>{
      const deps=fixture();deps.readUser=vi.fn(async()=>user);
      await expect(resolveMobileLabPrincipal(31,44,deviceId,deps)).rejects.toThrow();
      expect(deps.teamPermission).not.toHaveBeenCalled();
    });
  it("denies an unauthorized tenant",async()=>{
    const deps=fixture();deps.authorizedTenants=vi.fn(async()=>[{id:99}]);
    await expect(resolveMobileLabPrincipal(31,44,deviceId,deps)).rejects.toThrow();
    expect(deps.teamTenant).not.toHaveBeenCalled();
  });
  it.each(["readUser","teamTenant","teamPermission","authorizedTenants"] as const)(
    "fails closed when %s fails",async(field)=>{
      const deps=fixture();
      Object.assign(deps,{[field]:vi.fn(async()=>{throw Error("denied");})});
      await expect(resolveMobileLabPrincipal(31,44,deviceId,deps)).rejects.toThrow();
    });
  it("rejects malformed identity before querying the database",async()=>{
    const deps=fixture();
    await expect(resolveMobileLabPrincipal(0,44,deviceId,deps)).rejects.toThrow();
    await expect(resolveMobileLabPrincipal(31,44,"bad",deps)).rejects.toThrow();
    expect(deps.readUser).not.toHaveBeenCalled();
  });
});

describe("native field permissions",()=>{
  it("requires transition and evaluates closure independently",async()=>{
    const deps=fixture();
    const result=await resolveMobileLabFieldAccess(31,44,deviceId,deps);
    expect(result.principal.teamId).toBe(55);
    expect(result.canClose).toBe(true);
    expect(deps.teamPermission).toHaveBeenCalledWith(identity,55,"occurrences.transition",44);
    expect(deps.teamPermission).toHaveBeenCalledWith(identity,55,"occurrences.close",44);
  });
  it("never infers closure permission from transition permission",async()=>{
    const deps=fixture();
    deps.teamPermission=vi.fn(async(_user,_team,permission)=>{if(permission==="occurrences.close")throw Error("denied");});
    expect((await resolveMobileLabFieldAccess(31,44,deviceId,deps)).canClose).toBe(false);
    deps.teamPermission=vi.fn(async(_user,_team,permission)=>{if(permission==="occurrences.transition")throw Error("denied");});
    await expect(resolveMobileLabFieldAccess(31,44,deviceId,deps)).rejects.toThrow();
  });
});
