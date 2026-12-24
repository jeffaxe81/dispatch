/**
 * #265 laboratory candidate: freeze membership and ordering as IDs, not data.
 * Each page rechecks current authorization and fetches currently visible rows.
 * No HTTP listener or production enablement. Store is intentionally process-local:
 * restart, expiry or a different instance invalidates the opaque cursor.
 * Completed snapshots are retained for retry unless admission needs their slot.
 */
import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {performance} from "node:perf_hooks";

export const MAX_INCIDENT_SNAPSHOT_IDS=5000;
const MAX_SNAPSHOTS=64;
const TTL_MS=120_000;

type PageDependencies<Row>={
  /** Server-derived identity/session, tenant, effective team, filters and sort. */
  authorize:()=>Promise<string>;
  /** Single scoped SQL statement in deterministic order; limit MAX+1. */
  selectIds:()=>Promise<number[]>;
  /** Reapply current tenant/team/filters, fetch only requested IDs. */
  selectRows:(ids:readonly number[])=>Promise<Row[]>;
};
type Snapshot={scope:string;size:number;ids:number[];expires:number;completed:boolean};
const validId=(id:number)=>Number.isSafeInteger(id)&&id>0;
const deny=():never=>{throw Error("Consulta de ocorrências inválida ou expirada; reinicie a paginação.");};

export function createIncidentSnapshotPager<Row>(rowId:(row:Row)=>number,now=()=>performance.now()){
  const secret=randomBytes(32);
  const snapshots=new Map<string,Snapshot>();
  const pruneExpired=(time:number)=>{
    for(const [key,value] of snapshots)if(value.expires<=time)snapshots.delete(key);
  };
  const signature=(body:string)=>createHmac("sha256",secret).update(body,"ascii").digest();
  function encode(id:string,offset:number){
    const body=id+"."+offset;
    return body+"."+signature(body).toString("base64url");
  }
  function decode(cursor:string){
    if(typeof cursor!=="string"||!/^([A-Za-z0-9_-]{22})\.([1-9]\d{0,3})\.([A-Za-z0-9_-]{43})$/.test(cursor))deny();
    const [id,offsetText,mac]=cursor.split(".");
    const supplied=Buffer.from(mac,"base64url");
    if(supplied.length!==32||supplied.toString("base64url")!==mac||
      !timingSafeEqual(signature(id+"."+offsetText),supplied))deny();
    return {id,offset:Number(offsetText)};
  }
  return {
    async page(deps:PageDependencies<Row>,size:number,cursor?:string){
      if(!Number.isSafeInteger(size)||size<1||size>100)deny();
      const started=now();
      if(!Number.isFinite(started))deny();
      pruneExpired(started);
      const scope=await deps.authorize();
      if(typeof scope!=="string"||!scope||scope.length>2048)deny();
      let offset=0,id:string,snapshot:Snapshot;
      if(cursor!==undefined){
        const decoded=decode(cursor);id=decoded.id;offset=decoded.offset;
        const existing=snapshots.get(id);
        if(!existing||existing.scope!==scope||existing.size!==size||
          offset>=existing.ids.length||offset%size!==0||existing.expires<=now())return deny();
        snapshot=existing;
      }else{
        const ids=await deps.selectIds();
        if(ids.length>MAX_INCIDENT_SNAPSHOT_IDS||!ids.every(validId)||new Set(ids).size!==ids.length)deny();
        id=randomBytes(16).toString("base64url");
        snapshot={scope,size,ids:[...ids],expires:started+TTL_MS,completed:false};
      }
      const requested=snapshot.ids.slice(offset,offset+size);
      let rows:Row[],current:string;
      try {
        rows=requested.length?await deps.selectRows(requested):[];
        current=await deps.authorize();
      } catch(cause) {
        // This continuation already matched the authorized scope. A failed
        // read or a denial during reauthorization invalidates that snapshot;
        // preserve the original error (including 401/403) for the caller.
        if(cursor!==undefined&&snapshots.get(id)===snapshot)snapshots.delete(id);
        throw cause;
      }
      const end=now();
      if(current!==scope||!Number.isFinite(end)||end<started||end>=snapshot.expires||
        (cursor!==undefined&&snapshots.get(id)!==snapshot)){
        if(cursor!==undefined)snapshots.delete(id);
        deny();
      }
      const keyed=new Map(rows.map(row=>[rowId(row),row]));
      if(rows.length!==requested.length||keyed.size!==rows.length||requested.some(key=>!keyed.has(key))){
        if(cursor!==undefined)snapshots.delete(id);
        deny();
      }
      const next=offset+size;
      const hasNext=next<snapshot.ids.length;
      if(cursor===undefined&&hasNext){
        // Authorization and SQL may have consumed time since the first sweep.
        pruneExpired(end);
        if(snapshots.size>=MAX_SNAPSHOTS){
          // Only reclaim a completed query; do not evict any active cursor.
          for(const [key,value] of snapshots){
            if(value.completed){snapshots.delete(key);break;}
          }
        }
        if(snapshots.size>=MAX_SNAPSHOTS)deny();
        snapshots.set(id,snapshot);
      }else if(cursor!==undefined&&!hasNext){
        snapshot.completed=true;
      }
      return {rows:requested.map(key=>keyed.get(key)!),total:snapshot.ids.length,
        nextCursor:hasNext?encode(id,next):null};
    },
  };
}
