import {createHmac,randomBytes} from "node:crypto";
import {isIP} from "node:net";
import {performance} from "node:perf_hooks";
import type {RequestHandler} from "express";

const GPS_PROCEDURE="teams.recordLocation";
export const GPS_ONLY_JSON_LIMIT_BYTES=64*1024;
export const GPS_INGRESS_POLICY={
  windowMs:60_000,
  sourceLimit:1200,
  globalLimit:12_000,
  maxSources:2048,
} as const;

type Policy={windowMs:number;sourceLimit:number;globalLimit:number;maxSources:number};

/** tRPC uses comma-separated paths for batches. Work on the mounted path, not
 * a caller-controlled operation name in the JSON body or query string. */
export function gpsIngressPaths(path:string){
  let decoded=path;
  try{decoded=decodeURIComponent(path);}catch{/* malformed paths still match literal GPS names */}
  const paths=decoded.replace(/^\/+|\/+$/g,"").split(",").map(part=>{
    try{return decodeURIComponent(part).replace(/^\/+|\/+$/g,"");}
    catch{return part;}
  });
  return {gps:paths.filter(part=>part===GPS_PROCEDURE).length,total:paths.length};
}

/** A shared IPv6 /64 limits churn of privacy addresses; normalize mapped IPv4.
 * Express req.ip is the only proxy-aware input; never trust a raw XFF header. */
function sourceKey(address:string|undefined):string{
  if(!address)return "unknown";
  const version=isIP(address);
  if(version===4)return "v4:"+address;
  if(version!==6)return "unknown";
  try{
    const canonical=new URL("http://["+address+"]/").hostname.slice(1,-1);
    const split=canonical.split("::");
    const left=split[0]?split[0].split(":"):[];
    const right=split[1]?split[1].split(":"):[];
    const parts=split.length===2?[...left,...Array(8-left.length-right.length).fill("0"),...right]:left;
    if(parts.length!==8)return "unknown";
    const nums=parts.map(part=>Number.parseInt(part,16));
    if(nums.slice(0,5).every(part=>part===0)&&nums[5]===0xffff){
      return "v4:"+[nums[6]>>8,nums[6]&255,nums[7]>>8,nums[7]&255].join(".");
    }
    return "v6:"+nums.slice(0,4).map(n=>n.toString(16)).join(":");
  }catch{return "unknown";}
}

/** Per-process defense-in-depth BEFORE body parsing/authentication. All GPS
 * calls count, even forged cookies and invalid methods. Batch weight counts
 * each GPS operation, not just the envelope. A finite overflow bucket avoids
 * evicting active sources or growing memory with arbitrary addresses.
 *
 * Only ephemeral salted source digests are retained; no request data is
 * logged. Actor/storage quotas remain authoritative in MySQL. An external
 * reverse proxy/WAF is still required for network-level traffic control; the
 * separate cluster guard reserves GPS admission capacity across replicas.
 */
export function createGpsIngressGuard(
  policy:Policy=GPS_INGRESS_POLICY,now:()=>number=()=>performance.now(),
):RequestHandler{
  if(!Object.values(policy).every(n=>Number.isSafeInteger(n)&&n>0)||
    policy.sourceLimit>policy.globalLimit)throw Error("Invalid GPS ingress policy.");
  let started=now(),global=0,overflow=0;
  let salt=randomBytes(32);
  const sources=new Map<string,number>();
  return (req,res,next)=>{
    const {gps:cost}=gpsIngressPaths(req.path);
    if(cost===0){next();return;}
    const current=now();
    if(current-started>=policy.windowMs){
      started=current;global=0;overflow=0;sources.clear();salt=randomBytes(32);
    }
    const source=createHmac("sha256",salt).update(sourceKey(req.ip??req.socket.remoteAddress)).digest("hex");
    const known=sources.get(source);
    const useOverflow=known===undefined&&sources.size>=policy.maxSources;
    const used=useOverflow?overflow:(known??0);
    if(cost>policy.sourceLimit-used||cost>policy.globalLimit-global){
      const retryAfter=Math.max(1,Math.ceil((policy.windowMs-(current-started))/1000));
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Retry-After",String(retryAfter));
      res.status(429).json({error:{json:{
        message:"A central está limitando solicitações GPS. Aguarde e tente novamente.",
        code:-32029,data:{code:"TOO_MANY_REQUESTS",httpStatus:429},
      }}});
      return;
    }
    global+=cost;
    if(useOverflow)overflow+=cost;
    else sources.set(source,used+cost);
    next();
  };
}

/** Preserve mixed/legacy batches under the existing parser policy. Current
 * Central sends GPS separately so its small payload can be parsed safely. */
export function gpsOnlyJsonParser(parser:RequestHandler):RequestHandler{
  return (req,res,next)=>{
    const {gps,total}=gpsIngressPaths(req.path);
    if(gps>0&&gps===total)parser(req,res,next);
    else next();
  };
}
