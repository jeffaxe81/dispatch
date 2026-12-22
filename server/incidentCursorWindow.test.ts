import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { IncidentCursorWindows, orderCursorRows } from "./incidentCursorWindow.ts";

const ids=Array.from({length:50},(_,i)=>50-i);
const now=1_000_000;

describe("Central #265 — frozen incident cursor window",()=>{
  it("visits exactly the 50 original IDs despite 100 concurrent front insertions",()=>{
    const windows=new IncidentCursorWindows();
    const first=windows.start("scope-A",ids,25,now);
    const current=[...Array.from({length:100},(_,i)=>150-i),...ids];
    const next=windows.read("scope-A",first.nextCursor!,25,now+1);
    const rows=orderCursorRows(next.ids,current.filter(id=>next.ids.includes(id)).map(id=>({incident:{id}})));
    assert.deepEqual(first.ids,[...Array.from({length:25},(_,i)=>50-i)]);
    assert.deepEqual(rows.map(row=>row.incident.id),[...Array.from({length:25},(_,i)=>25-i)]);
    assert.deepEqual([...first.ids,...next.ids],ids);
    assert.equal(next.total,50);
    assert.equal(next.nextCursor,null);
  });

  it("keeps the original ordering even if the live query returns a different order",()=>{
    assert.deepEqual(orderCursorRows([3,1,2],[{incident:{id:1}},{incident:{id:2}},{incident:{id:3}}]).map(r=>r.incident.id),[3,1,2]);
  });

  it("rejects a missing or duplicate live row rather than silently skipping it",()=>{
    assert.throws(()=>orderCursorRows([3,1],[{incident:{id:3}}]));
    assert.throws(()=>orderCursorRows([3,1],[{incident:{id:3}},{incident:{id:3}}]));
  });

  it("rejects scope, session, filters, page-size and signed-token changes",()=>{
    const windows=new IncidentCursorWindows();
    const first=windows.start("scope-A",ids,25,now);
    const token=first.nextCursor!;
    assert.throws(()=>windows.read("scope-B",token,25,now+1));
    assert.throws(()=>windows.read("scope-A",token,20,now+1));
    const tampered=(token[0]==="a"?"b":"a")+token.slice(1);
    assert.throws(()=>windows.read("scope-A",tampered,25,now+1));
    assert.deepEqual(windows.read("scope-A",token,25,now+1).ids,ids.slice(25));
  });

  it("rejects expired and post-restart tokens instead of falling back to offset",()=>{
    const windows=new IncidentCursorWindows();
    const first=windows.start("scope-A",ids,25,now);
    assert.throws(()=>windows.read("scope-A",first.nextCursor!,25,now+300_001));
    assert.throws(()=>new IncidentCursorWindows().read("scope-A",first.nextCursor!,25,now+1));
  });

  it("never accepts an oversized or duplicated snapshot",()=>{
    const windows=new IncidentCursorWindows();
    assert.throws(()=>windows.start("scope-A",Array.from({length:10_001},(_,i)=>i+1),25,now));
    assert.throws(()=>windows.start("scope-A",[1,1],25,now));
  });

  it("returns the final partial page and handles an empty window",()=>{
    const windows=new IncidentCursorWindows();
    const first=windows.start("scope-A",[3,2,1],2,now);
    assert.deepEqual(windows.read("scope-A",first.nextCursor!,2,now+1),{ids:[1],total:3,nextCursor:null});
    assert.deepEqual(windows.start("scope-A",[],25,now),{ids:[],total:0,nextCursor:null});
  });
});
