import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {createIncidentSnapshotPager} from "./incidentSnapshotPager";

function fixture() {
  let now=1000, scope="session-a/tenant-a/team-a/filter-a";
  let rows=Array.from({length:51},(_,i)=>({id:51-i}));
  const pager=createIncidentSnapshotPager<{id:number}>(row=>row.id,()=>now);
  const page=(cursor?:string,size=10)=>pager.page({
    authorize:async()=>scope,
    selectIds:async()=>rows.map(row=>row.id),
    selectRows:async ids=>rows.filter(row=>ids.includes(row.id)),
  },size,cursor);
  return {page,insert:()=>{rows=[...Array.from({length:101},(_,i)=>({id:152-i})),...rows];},
    remove:(id:number)=>{rows=rows.filter(row=>row.id!==id);},
    scope:(s:string)=>{scope=s;},tick:(ms:number)=>{now+=ms;}};
}

describe("frozen incident paging candidate (#265)",()=>{
  it("keeps all original members exactly once when 101 newer incidents arrive",async()=>{
    const f=fixture();let page=await f.page();
    assert.deepEqual(page.rows.map(r=>r.id),[51,50,49,48,47,46,45,44,43,42]);
    assert.equal(page.total,51);
    const collected=page.rows.map(r=>r.id);
    f.insert();
    while(page.nextCursor){
      page=await f.page(page.nextCursor); assert.equal(page.total,51);
      collected.push(...page.rows.map(r=>r.id));
    }
    assert.deepEqual(collected,Array.from({length:51},(_,i)=>51-i));
    assert.equal(new Set(collected).size,51);
  });
  it("denies changed tenant, team, filter or session scope without consuming the original cursor",async()=>{
    const f=fixture(); const first=await f.page();assert.ok(first.nextCursor);
    for(const scope of ["session-b/tenant-a/team-a/filter-a","session-a/tenant-b/team-a/filter-a",
      "session-a/tenant-a/team-b/filter-a","session-a/tenant-a/team-a/filter-b"]){
      f.scope(scope); await assert.rejects(f.page(first.nextCursor));
    }
    f.scope("session-a/tenant-a/team-a/filter-a");
    assert.equal((await f.page(first.nextCursor)).rows[0]?.id,41);
  });
  it("rejects tampered cursor and changed page size",async()=>{
    const f=fixture();const first=await f.page();assert.ok(first.nextCursor);
    const altered=(first.nextCursor[0]==="A"?"B":"A")+first.nextCursor.slice(1);
    await assert.rejects(f.page(altered));
    await assert.rejects(f.page(first.nextCursor,11));
  });
  it("invalidates rather than silently omit a row no longer visible",async()=>{
    const f=fixture();const first=await f.page();assert.ok(first.nextCursor);
    f.remove(41);await assert.rejects(f.page(first.nextCursor));
    await assert.rejects(f.page(first.nextCursor));
  });
  it("expires without extending the original lifetime across reads",async()=>{
    const f=fixture();const first=await f.page();assert.ok(first.nextCursor);
    f.tick(119999); const second=await f.page(first.nextCursor); assert.ok(second.nextCursor);
    f.tick(1);await assert.rejects(f.page(second.nextCursor));
  });
  it("revalidates authorization after rows have been read",async()=>{
    let scope="one";
    const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>1000);
    await assert.rejects(pager.page({authorize:async()=>scope,
      selectIds:async()=>[3,2,1],selectRows:async ids=>{scope="two";return ids.map(id=>({id}));}},2));
  });
  for(const failure of ["read","reauthorize"] as const){
    it(`invalidates an authorized continuation after ${failure} fails, retaining the original error`,async()=>{
      const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>1000);
      const fault=new Error(failure==="read"?"Synthetic database failure":"Synthetic scope denial");
      let active=false,authCalls=0;
      const deps={
        authorize:async()=>{
          if(active&&failure==="reauthorize"&&++authCalls===2)throw fault;
          return "same-authorized-scope";
        },
        selectIds:async()=>[5,4,3,2,1],
        selectRows:async(ids:readonly number[])=>{
          if(active&&failure==="read")throw fault;
          return ids.map(id=>({id}));
        }
      };
      const first=await pager.page(deps,2);
      assert.ok(first.nextCursor);
      active=true;
      await assert.rejects(pager.page(deps,2,first.nextCursor),error=>error===fault);
      active=false;
      // A previously successful cursor is no longer usable after failure.
      await assert.rejects(pager.page(deps,2,first.nextCursor));
      // An explicit new query is allowed, rather than disabling the scope.
      const fresh=await pager.page(deps,2);
      assert.deepEqual(fresh.rows,[{id:5},{id:4}]);
      assert.ok(fresh.nextCursor);
      assert.notEqual(fresh.nextCursor,first.nextCursor);
    });
  }
  it("returns rows in captured SQL order even when DB returns IN results in another order",async()=>{
    const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>1000);
    const result=await pager.page({authorize:async()=>"same",
      selectIds:async()=>[9,2,8],selectRows:async ids=>[...ids].reverse().map(id=>({id}))},3);
    assert.deepEqual(result.rows.map(r=>r.id),[9,2,8]);assert.equal(result.nextCursor,null);
  });

  it("reclaims a completed snapshot under capacity pressure without evicting active snapshots",async()=>{
    const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>1000);
    const deps=(scope:string)=>({authorize:async()=>scope,selectIds:async()=>[3,2,1],
      selectRows:async(ids:readonly number[])=>ids.map(id=>({id}))});
    const completed=await pager.page(deps("completed"),2);
    assert.ok(completed.nextCursor);
    const last=await pager.page(deps("completed"),2,completed.nextCursor);
    assert.equal(last.nextCursor,null);
    // Network retry remains possible while the completed snapshot is retained.
    assert.deepEqual(await pager.page(deps("completed"),2,completed.nextCursor),last);
    const active=await Promise.all(Array.from({length:63},(_,i)=>pager.page(deps("active-"+i),2)));
    const fresh=await pager.page(deps("fresh"),2);
    assert.ok(fresh.nextCursor);
    await assert.rejects(pager.page(deps("completed"),2,completed.nextCursor));
    // No snapshot with outstanding pages was removed to make room.
    for(const [i,p] of active.entries()){
      assert.ok(p.nextCursor);
      assert.deepEqual((await pager.page(deps("active-"+i),2,p.nextCursor)).rows,[{id:1}]);
    }
  });
  it("still rejects a new snapshot when all existing snapshots have pending pages",async()=>{
    const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>1000);
    const deps={authorize:async()=>"same",selectIds:async()=>[3,2,1],
      selectRows:async(ids:readonly number[])=>ids.map(id=>({id}))};
    const active=await Promise.all(Array.from({length:64},()=>pager.page(deps,2)));
    await assert.rejects(pager.page(deps,2));
    assert.ok(active[0].nextCursor);
    assert.deepEqual((await pager.page(deps,2,active[0].nextCursor)).rows,[{id:1}]);
  });
  it("reclaims snapshots that expire during asynchronous selection before admitting a new query",async()=>{
    let now=1000;
    const pager=createIncidentSnapshotPager<{id:number}>(r=>r.id,()=>now);
    const deps={authorize:async()=>"same",selectIds:async()=>[3,2,1],
      selectRows:async(ids:readonly number[])=>ids.map(id=>({id}))};
    const old=await Promise.all(Array.from({length:64},()=>pager.page(deps,2)));
    now=120999;
    const fresh=await pager.page({...deps,selectRows:async ids=>{now=121000;return ids.map(id=>({id}));}},2);
    assert.ok(fresh.nextCursor);
    assert.ok(old[0].nextCursor);
    await assert.rejects(pager.page(deps,2,old[0].nextCursor));
    assert.deepEqual((await pager.page(deps,2,fresh.nextCursor)).rows,[{id:1}]);
  });
});
