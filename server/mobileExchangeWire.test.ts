import {describe,it,expect,vi} from "vitest";
import {decodeNativeExchangeWire,encodeNativeExchangeResult,runNativeExchangeWireLab,runNativeExchangeStreamLab,NATIVE_EXCHANGE_CONTENT_TYPE} from "./mobileExchangeWire";
const value={code:"A".repeat(43),codeVerifier:"v".repeat(43),clientId:"dispatch-lab",redirectUri:"https://app.example.test/callback",nonce:"B".repeat(42)+"A",signature:"AA"};
const bytes=(s:string)=>new TextEncoder().encode(s);
const body=bytes(JSON.stringify(value));
const principal={userId:31,organizationId:44,teamId:55,deviceId:"DEVICE_LAB_123456",userActive:true,role:"agente",serverAuthorizesOrganization:true,serverAuthorizesTeam:true};
const now=1_800_000_000_000;
describe("native canonical exchange wire",()=>{
  it("passes only six canonical fields and trusted server principal to atomic issuance",async()=>{
    const exchange=vi.fn(async()=>({handle:"A".repeat(43),expiresAtMs:now+900_000}));
    const r=await runNativeExchangeWireLab({method:"POST",contentType:NATIVE_EXCHANGE_CONTENT_TYPE,body},principal,now,exchange);
    expect(exchange).toHaveBeenCalledWith(value,principal,now);
    expect(r).toEqual({status:200,headers:{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"cache-control":"no-store","pragma":"no-cache"},body:JSON.stringify({handle:"A".repeat(43),expiresAtMs:now+900_000})});
  });
  it.each(["",JSON.stringify(value,null,2),"\uFEFF"+JSON.stringify(value),
    JSON.stringify({...value,userId:99}),JSON.stringify({...value,serverAuthorizesTeam:true}),
    JSON.stringify(value).replace('{"code":','{"code":"wrong","code":')," ".repeat(4097)])("rejects malformed or noncanonical wire",raw=>{
    expect(()=>decodeNativeExchangeWire(bytes(raw))).toThrow();
  });
  it("rejects malformed UTF-8",()=>expect(()=>decodeNativeExchangeWire(Uint8Array.of(0xc0,0xaf))).toThrow());
  it.each([["GET",NATIVE_EXCHANGE_CONTENT_TYPE],["POST","text/plain"]])("rejects method/media type before issuing session",async(method,contentType)=>{
    const exchange=vi.fn();
    await expect(runNativeExchangeWireLab({method,contentType,body},principal,now,exchange)).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
  });
  it.each([{handle:"invalid",expiresAtMs:now+1},{handle:"A".repeat(43),expiresAtMs:now},
    {handle:"A".repeat(43),expiresAtMs:now+900_001},{handle:"B".repeat(43),expiresAtMs:now+1}])("rejects invalid session response",result=>{
    expect(()=>encodeNativeExchangeResult(result,now)).toThrow();
  });
});

describe("bounded streaming native exchange",()=>{
  async function* chunks(...parts:Uint8Array[]){yield* parts;}
  const req=(parts:Uint8Array[],contentLength?:string)=>({
    method:"POST",contentType:NATIVE_EXCHANGE_CONTENT_TYPE,contentLength,chunks:chunks(...parts),
  });
  it.each([undefined,String(body.length)])("accepts fragmented canonical body (%s)",async(contentLength)=>{
    const resolve=vi.fn(async()=>principal);
    const exchange=vi.fn(async()=>({handle:"A".repeat(43),expiresAtMs:now+900_000}));
    const response=await runNativeExchangeStreamLab(req([body.slice(0,17),body.slice(17)],contentLength),resolve,now,exchange);
    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(exchange).toHaveBeenCalledWith(value,principal,now);
  });
  it.each(["0","-1","01","4097","1, 2",String(body.length)+"\n",String(body.length-1),String(body.length+1)])("rejects invalid length %s before resolving identity",async(length)=>{
    const resolve=vi.fn(async()=>principal);const exchange=vi.fn();
    await expect(runNativeExchangeStreamLab(req([body],length),resolve,now,exchange)).rejects.toThrow();
    expect(resolve).not.toHaveBeenCalled();expect(exchange).not.toHaveBeenCalled();
  });
  it("rejects empty, malformed, oversized and interrupted bodies before resolving identity",async()=>{
    const resolve=vi.fn(async()=>principal);const exchange=vi.fn();
    async function* interrupted(){yield body.slice(0,10);throw Error("transport interrupted");}
    for(const request of [req([]),req([bytes("{}")]),req([new Uint8Array(4097)]),
      {...req([]),chunks:interrupted()}]){
      await expect(runNativeExchangeStreamLab(request,resolve,now,exchange)).rejects.toThrow();
    }
    expect(resolve).not.toHaveBeenCalled();expect(exchange).not.toHaveBeenCalled();
  });
});
