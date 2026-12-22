import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";

/** Lab candidate. Bounded per-process windows; expiry/restart must restart
 * the listing, never silently switch back to live LIMIT/OFFSET. */
export const MAX_INCIDENT_CURSOR_ROWS=10_000;
const TTL_MS=5*60*1000;
const MAX_WINDOWS=64;
export class IncidentCursorWindowError extends Error {
  constructor(){ super("Janela de ocorrências indisponível. Reinicie a consulta."); }
}
type Window={scope:string; ids:number[]; size:number; expiresAt:number};
export type IncidentCursorPage={ids:number[]; total:number; nextCursor:string|null};

export class IncidentCursorWindows {
  private readonly windows=new Map<string,Window>();
  private readonly key=randomBytes(32);

  private prune(now:number){
    for(const [id,window] of this.windows)if(window.expiresAt<=now)this.windows.delete(id);
  }
  private signature(body:string){
    return createHmac("sha256",this.key).update("incident-cursor-v1:").update(body).digest("hex");
  }
  private page(id:string,window:Window,position:number):IncidentCursorPage{
    const ids=window.ids.slice(position,position+window.size);
    const next=position+ids.length;
    const body=id+"."+next;
    return {ids,total:window.ids.length,nextCursor:next<window.ids.length?body+"."+this.signature(body):null};
  }
  start(scope:string,ids:readonly number[],size:number,now=Date.now()):IncidentCursorPage{
    if(!scope||!Number.isSafeInteger(size)||size<1||size>100||
       ids.length>MAX_INCIDENT_CURSOR_ROWS||ids.some(id=>!Number.isSafeInteger(id)||id<1)||
       new Set(ids).size!==ids.length)throw new IncidentCursorWindowError();
    const window={scope,ids:[...ids],size,expiresAt:now+TTL_MS};
    const id=randomBytes(16).toString("hex");
    if(ids.length>size){
      this.prune(now);
      while(this.windows.size>=MAX_WINDOWS){
        const oldest=this.windows.keys().next().value;
        if(oldest===undefined)break;
        this.windows.delete(oldest);
      }
      this.windows.set(id,window);
    }
    return this.page(id,window,0);
  }
  read(scope:string,token:string,size:number,now=Date.now()):IncidentCursorPage{
    this.prune(now);
    const match=/^([a-f0-9]{32})\.([1-9][0-9]{0,4})\.([a-f0-9]{64})$/.exec(token);
    if(!match)throw new IncidentCursorWindowError();
    const [,id,positionText,signature]=match;
    const expected=this.signature(id+"."+positionText);
    if(!timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(expected,"hex")))throw new IncidentCursorWindowError();
    const window=this.windows.get(id);
    const position=Number(positionText);
    if(!window||window.scope!==scope||window.size!==size||
       position>=window.ids.length||position%window.size!==0)throw new IncidentCursorWindowError();
    return this.page(id,window,position);
  }
}

/** Fetch each page under the *current* authorized WHERE. A removed or
 * out-of-scope record invalidates the window; never return a partial page. */
export function orderCursorRows<T extends {incident:{id:number}}>(ids:readonly number[],rows:readonly T[]):T[]{
  const byId=new Map(rows.map(row=>[row.incident.id,row]));
  if(rows.length!==ids.length||byId.size!==ids.length)throw new IncidentCursorWindowError();
  return ids.map(id=>{
    const row=byId.get(id);
    if(!row)throw new IncidentCursorWindowError();
    return row;
  });
}
