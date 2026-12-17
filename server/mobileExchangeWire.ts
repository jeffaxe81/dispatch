/**
 * F114: strict wire adapter for the native HTTPS exchange candidate.
 * Not mounted as an HTTP endpoint. The trusted principal must be resolved
 * by server authentication; never derive it from the JSON body.
 */
import {parseMobileProofExchange} from "./mobileProofExchange";
import {issueAtomicProofBoundLabSession} from "./mobileAtomicProofExchange";
import type {NativeAccessRequest} from "./mobileAuthContract";

export const NATIVE_EXCHANGE_PATH="/api/mobile/v1/exchange";
export const NATIVE_EXCHANGE_CONTENT_TYPE="application/json; charset=utf-8";
export const NATIVE_EXCHANGE_MAX_BYTES=4096;
const DENIED="Troca de autorização móvel recusada.";
function deny():never{throw Error(DENIED);}
function canonicalToken(value:unknown):value is string{
  if(typeof value!=="string"||value.length!==43||/[^A-Za-z0-9_-]/.test(value))return false;
  const bytes=Buffer.from(value,"base64url");
  return bytes.length===32&&bytes.toString("base64url")===value;
}
export function decodeNativeExchangeWire(body:Uint8Array){
  if(!(body instanceof Uint8Array)||body.length===0||body.length>NATIVE_EXCHANGE_MAX_BYTES)deny();
  let raw:string;
  try {raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(body);} catch {deny();}
  let parsed:unknown;
  try {parsed=JSON.parse(raw);}catch{deny();}
  const value=parseMobileProofExchange(parsed);
  // Exact canonical encoding rejects duplicate JSON keys, unknown fields,
  // alternate escaping and BOM. Client serializer uses this fixed field order.
  if(raw!==JSON.stringify(value))deny();
  return value;
}
export function encodeNativeExchangeResult(result:{handle:string;expiresAtMs:number},now:number):string{
  if(!canonicalToken(result.handle)||!Number.isSafeInteger(now)||now<=0||
    !Number.isSafeInteger(result.expiresAtMs)||result.expiresAtMs<=now||
    result.expiresAtMs-now>15*60_000)deny();
  return JSON.stringify({handle:result.handle,expiresAtMs:result.expiresAtMs});
}
export async function runNativeExchangeWireLab(
  request:{method:string;contentType:string;body:Uint8Array},
  principal:NativeAccessRequest,now:number,
  exchange=issueAtomicProofBoundLabSession,
):Promise<{status:200;headers:Record<string,string>;body:string}>{
  if(request.method!=="POST"||request.contentType!==NATIVE_EXCHANGE_CONTENT_TYPE)deny();
  if(!Number.isSafeInteger(now)||now<=0)deny();
  const input=decodeNativeExchangeWire(request.body);
  const result=await exchange(input,principal,now);
  return {status:200,headers:{"content-type":NATIVE_EXCHANGE_CONTENT_TYPE,"cache-control":"no-store","pragma":"no-cache"},
    body:encodeNativeExchangeResult(result,now)};
}
