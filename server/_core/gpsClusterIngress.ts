import {performance} from "node:perf_hooks";
import type {RequestHandler} from "express";
import {gpsIngressPaths} from "./gpsIngressGuard";

export const GPS_CLUSTER_INGRESS_POLICY={
  windowSeconds:60,
  limit:24_000,
  leaseSize:64,
  maxWaiters:128,
  unavailableBackoffMs:1000,
  reservationTimeoutMs:5000,
} as const;

export type GpsClusterLease={granted:number;remainingMs:number};
export type ReserveGpsClusterLease=(requested:number)=>Promise<GpsClusterLease>;
type Decision={status:200|429|503;retryAfter:number};

/** Each grant is reserved durably before use. Unused capacity is never returned
 * (including crash/restart), so a replica cannot over-admit after failure.
 * The monotonic deadline is measured from BEFORE the database call, preventing
 * a delayed response or an application wall-clock shift from extending a lease.
 */
export function createGpsClusterAdmission(
  reserve:ReserveGpsClusterLease,now:()=>number=()=>performance.now(),
  reservationTimeoutMs:number=GPS_CLUSTER_INGRESS_POLICY.reservationTimeoutMs,
){
  const policy=GPS_CLUSTER_INGRESS_POLICY;
  let left=0,deadline=0,exhausted=false,unavailableUntil=0,waiters=0;
  let pending:Promise<void>|undefined;
  let reservationTimedOut=false;
  if(!Number.isSafeInteger(reservationTimeoutMs)||reservationTimeoutMs<=0)
    throw Error("Invalid GPS reservation timeout");
  const throttled=():Decision=>({status:429,retryAfter:Math.max(1,Math.ceil((deadline-now())/1000))});
  const unavailable=():Decision=>({status:503,retryAfter:1});
  const admitted=():Decision=>({status:200,retryAfter:0});
  function debit(cost:number):boolean{
    if(now()>=deadline){left=0;exhausted=false;}
    if(left<cost)return false;
    left-=cost;return true;
  }
  return async (cost:number):Promise<Decision>=>{
    if(!Number.isSafeInteger(cost)||cost<=0||cost>policy.limit)return throttled();
    if(debit(cost))return admitted();
    if(reservationTimedOut||now()<unavailableUntil)return unavailable();
    if(exhausted)return throttled();
    // Keep a single database reservation in flight and bound the attached
    // requests even if acquiring a DB connection stalls indefinitely.
    if(waiters>=policy.maxWaiters)return {status:429,retryAfter:1};
    waiters++;
    try{
      if(!pending){
        const started=now(),requested=Math.max(cost,policy.leaseSize);
        // A grant cannot be mixed with a previous window. Conservatively
        // forfeit an insufficient remainder instead of double spending it.
        left=0;deadline=0;exhausted=false;
        // Release attached HTTP requests on timeout, without starting another
        // DB reservation until the first one actually settles. A late grant is
        // forfeited: it may already have been committed by MySQL.
        pending=new Promise<void>(resolve=>{
          const timer=setTimeout(()=>{
            reservationTimedOut=true;
            unavailableUntil=now()+policy.unavailableBackoffMs;
            resolve();
          },reservationTimeoutMs);
          void Promise.resolve().then(()=>reserve(requested)).then(result=>{
            if(reservationTimedOut)return;
            if(!Number.isSafeInteger(result.granted)||result.granted<0||result.granted>requested||
               !Number.isFinite(result.remainingMs)||result.remainingMs<=0||
               result.remainingMs>policy.windowSeconds*1000)throw Error("Invalid GPS cluster lease");
            deadline=started+result.remainingMs;
            if(now()<deadline){left=result.granted;exhausted=result.granted<requested;}
          }).catch(()=>{
            left=0;deadline=0;exhausted=false;unavailableUntil=now()+policy.unavailableBackoffMs;
          }).finally(()=>{
            clearTimeout(timer);
            pending=undefined;
            reservationTimedOut=false;
            resolve();
          });
        });
      }
      await pending;
      if(debit(cost))return admitted();
      if(reservationTimedOut||now()<unavailableUntil)return unavailable();
      // If the concurrent waiters spent the grant, the next HTTP request can
      // refill. Do not spin on the database or build unbounded promise queues.
      return exhausted?throttled():{status:429,retryAfter:1};
    }finally{waiters--;}
  };
}

export function createGpsClusterIngressGuard(reserve:ReserveGpsClusterLease):RequestHandler{
  const acquire=createGpsClusterAdmission(reserve);
  return (req,res,next)=>{
    const {gps:cost}=gpsIngressPaths(req.path);
    if(!cost){next();return;}
    void acquire(cost).then(decision=>{
      if(req.aborted||res.destroyed)return;
      if(decision.status===200){next();return;}
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Retry-After",String(decision.retryAfter));
      const unavailable=decision.status===503;
      res.status(decision.status).json({error:{json:{
        message:unavailable?"Admissão GPS temporariamente indisponível. Tente novamente.":"Limite compartilhado de solicitações GPS atingido. Aguarde e tente novamente.",
        code:unavailable?-32003:-32029,
        data:{code:unavailable?"SERVICE_UNAVAILABLE":"TOO_MANY_REQUESTS",httpStatus:decision.status},
      }}});
    }).catch(next);
  };
}
