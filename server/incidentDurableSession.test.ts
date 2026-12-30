import assert from "node:assert/strict";
import { describe,it } from "vitest";
import { durableSessionEpoch,isIncidentDurableLabEnabled } from "./incidentDurableSession";
const session={userId:9,jti:"a".repeat(64)};
const scope={actorUserId:9,organizationId:5,teamId:7};
describe("F284 session epoch and exact laboratory gate",()=>{
  it("returns stable, domain-separated non-credential marker across instances",()=>{
    const tag=durableSessionEpoch(session,scope);
    assert.match(tag,/^[a-f0-9]{64}$/);
    assert.notEqual(tag,session.jti);
    assert.equal(durableSessionEpoch({...session},{...scope}),tag);
  });
  it("changes with new session, tenant or team; rejects foreign actor",()=>{
    const marker=durableSessionEpoch(session,scope);
    assert.notEqual(durableSessionEpoch({...session,jti:"b".repeat(64)},scope),marker);
    assert.notEqual(durableSessionEpoch(session,{...scope,organizationId:6}),marker);
    assert.notEqual(durableSessionEpoch(session,{...scope,teamId:8}),marker);
    assert.throws(()=>durableSessionEpoch(session,{...scope,actorUserId:10}));
    assert.throws(()=>durableSessionEpoch({...session,jti:"invalid"},scope));
  });
  it("keeps the exact test/homologation/loopback disposable MySQL gate",()=>{
    const url="mysql://r004_test:synthetic@127.0.0.1:3306/dispatch_r004_homologation";
    const env={NODE_ENV:"test",AXE_RUNTIME_ENV:"homologation",AXE_R004_MYSQL_TESTS:"true",
      AXE_R004_MYSQL_TEST_DATABASE_URL:url,DATABASE_URL:url};
    assert.equal(isIncidentDurableLabEnabled(env),true);
    for(const patch of [{NODE_ENV:"production"},{AXE_RUNTIME_ENV:"production"},{AXE_R004_MYSQL_TESTS:"false"},
      {DATABASE_URL:"mysql://example.invalid/db"},{AXE_R004_MYSQL_TEST_DATABASE_URL:"invalid"}])
      assert.equal(isIncidentDurableLabEnabled({...env,...patch}),false);
    for(const invalid of [url.replace("127.0.0.1","localhost"),url.replace("dispatch_r004_homologation","other"),url+"?x=1"])
      assert.equal(isIncidentDurableLabEnabled({...env,DATABASE_URL:invalid,AXE_R004_MYSQL_TEST_DATABASE_URL:invalid}),false);
  });
});
