import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import {readAuthenticatedLabFieldSnapshot,type LabFieldSnapshotDependencies} from "./mobileFieldSnapshot";
import {MOBILE_SESSION_TTL_MS,type MobileSessionRow} from "./mobileSessionService";

const now=1_800_000_000_000;
const handle=Buffer.alloc(32,7).toString("base64url");
const principal={userId:31,organizationId:44,teamId:55,deviceId:"DEVICE_TEST_UUID_ABC_12345",
  userActive:true,role:"agente",serverAuthorizesOrganization:true,serverAuthorizesTeam:true};
const hash=(value:string)=>createHash("sha256").update(value,"ascii").digest("hex");
const row:MobileSessionRow={sessionHash:hash(handle),deviceHash:hash(principal.deviceId),
  userId:principal.userId,organizationId:principal.organizationId,teamId:principal.teamId,
  issuedAtMs:now-1_000,expiresAtMs:now-1_000+MOBILE_SESSION_TTL_MS,revokedAtMs:null};
const snapshot={rows:[],total:0,activeCount:0};
function fixture(){
  const readActive=vi.fn(async():Promise<MobileSessionRow|null>=>({...row}));
  const resolve=vi.fn(async()=>({...principal}));
  const read=vi.fn(async()=>snapshot);
  const clock=vi.fn(()=>now);
  const deps:LabFieldSnapshotDependencies={store:{readActive,create:vi.fn(async()=>{}),
    revokeSession:vi.fn(async()=>{}),revokeDevice:vi.fn(async()=>{})},resolve,read,now:clock};
  const run=()=>readAuthenticatedLabFieldSnapshot(handle,principal.userId,principal.organizationId,principal.deviceId,deps);
  return {readActive,resolve,read,clock,run};
}
describe("authenticated native snapshot issuance continuity",()=>{
  it("revalidates the same issued session before releasing the data",async()=>{
    const f=fixture();
    await expect(f.run()).resolves.toEqual(snapshot);
    expect(f.readActive).toHaveBeenCalledTimes(2);
    expect(f.resolve).toHaveBeenCalledTimes(2);
    expect(f.read).toHaveBeenCalledOnce();
  });
  it("denies a replacement even when identity and valid TTL are unchanged",async()=>{
    const f=fixture();
    f.readActive.mockResolvedValueOnce({...row}).mockResolvedValueOnce({...row,
      issuedAtMs:row.issuedAtMs+1,expiresAtMs:row.expiresAtMs+1});
    await expect(f.run()).rejects.toThrow("Consulta de ocorrências móvel não autorizada.");
    expect(f.read).toHaveBeenCalledOnce();
  });
  it("denies a session revoked while the snapshot was in flight",async()=>{
    const f=fixture();
    f.readActive.mockResolvedValueOnce({...row}).mockResolvedValueOnce(null);
    await expect(f.run()).rejects.toThrow();
    expect(f.read).toHaveBeenCalledOnce();
  });
  it("denies a team switch after the query even within the same tenant",async()=>{
    const f=fixture();
    f.resolve.mockResolvedValueOnce({...principal}).mockResolvedValueOnce({...principal,teamId:56});
    await expect(f.run()).rejects.toThrow();
    expect(f.read).toHaveBeenCalledOnce();
  });
  it("denies a clock rollback after the query",async()=>{
    const f=fixture();
    f.clock.mockReturnValueOnce(now).mockReturnValueOnce(now-1);
    await expect(f.run()).rejects.toThrow();
  });
});
