/**
 * Isolated CI-only storage integration: actual HTTP presign + streamed PUT,
 * real MySQL evidence ledger, local in-memory object store. No real provider.
 * Fail closed unless the exact loopback and disposable DB guardrails match.
 */
import assert from "node:assert/strict";
import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import mysql, { type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { isReservedIncidentEvidenceKey, storageGetSignedUrl } from "../../server/storage";
import { registerStorageProxy } from "../../server/_core/storageProxy";
import { COOKIE_NAME } from "../../shared/const";

type Mode = "success" | "presign_503" | "put_503_after_store" | "revoke_during_put" | "deactivate_team_during_put"
  | "revoke_grant_during_put" | "change_grant_scope_during_put" | "expire_grant_during_put" | "deactivate_org_during_put" | "transfer_tenant_during_put" | "reassign_during_put";
const STORE_ORIGIN = "http://127.0.0.1:8765";
const CI_KEY = "ci-synthetic-storage-only";

function guard(): string {
  let db: URL;
  try { db = new URL(process.env.DATABASE_URL ?? ""); }
  catch { throw new Error("Invalid CI database URL."); }
  if (process.env.CI !== "true" ||
      process.env.SESSION_AUTH_MYSQL_SMOKE !== "1" ||
      process.env.NODE_ENV !== "test" ||
      db.protocol !== "mysql:" ||
      db.hostname !== "127.0.0.1" ||
      db.pathname !== "/dispatch_auth_ci" ||
      process.env.BUILT_IN_FORGE_API_URL !== STORE_ORIGIN ||
      process.env.BUILT_IN_FORGE_API_KEY !== CI_KEY ||
      !process.env.JWT_SECRET ||
      Buffer.byteLength(process.env.JWT_SECRET, "utf8") < 32)
    throw new Error("Refusing storage HTTP smoke outside disposable loopback CI.");
  return db.href;
}

async function main() {
  const databaseUrl = guard();
  // Module dependencies read the Forge URL when imported; it is a CI-only
  // localhost endpoint. No environment switches after import are supported.
  const [{ hashLocalPassword, createLocalSessionToken, verifyLocalSessionToken },
    { revokeAllLocalAuthSessions, isLocalAuthSessionActive }, { addIncidentEvidence, listEvidenceReconciliationCandidates, listEvidenceIntegrityReview, uploadUserProfilePhoto }] = await Promise.all([
    import("../../server/localAuth"),
    import("../../server/localAuthSessions"),
    import("../../server/db"),
  ]);
  const conn = await mysql.createConnection(databaseUrl);
  let serverStarted = false;
  let proxyServer: Server | null = null;
  let proxyOrigin = "";
  let userId: number | null = null;
  let unrelatedUserId: number | null = null;
  let photoAdminId: number | null = null;
  let teamId: number | null = null;
  let unrelatedTeamId: number | null = null;
  let organizationId: number | null = null;
  let otherOrganizationId: number | null = null;
  let scopedRoleId: number | null = null;
  let uploadRoleId: number | null = null;
  let incidentId: number | null = null;
  let replacementAssignmentId: number | null = null;
  let mode: Mode = "success";
  // One-shot mutation inside the actual provider GET, before returning bytes.
  let duringGet: (() => Promise<unknown>) | undefined;
  let presignRequests = 0;
  let putRequests = 0;
  let readPresignRequests = 0;
  let readObjectRequests = 0;
  let deleteRequests = 0;
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  const signedGetTokens = new Map<string, { key: string; expiresAt: number }>();

  const isReservedProfilePhotoKey = (key: string) => /^profile-photos\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/.test(key);
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", STORE_ORIGIN);
      if (req.method === "GET" && url.pathname === "/v1/storage/presign/put") {
        presignRequests++;
        if (req.headers.authorization !== `Bearer ${CI_KEY}`)
          { res.writeHead(401); res.end(); return; }
        const key = url.searchParams.get("path");
        if (!key || (!isReservedIncidentEvidenceKey(key) && !isReservedProfilePhotoKey(key)))
          { res.writeHead(400); res.end(); return; }
        if (mode === "presign_503")
          { res.writeHead(503); res.end("synthetic storage presign unavailable"); return; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ url: STORE_ORIGIN + "/ci-blob/" + encodeURIComponent(key) }));
        return;
      }
      if (req.method === "PUT" && url.pathname.startsWith("/ci-blob/")) {
        putRequests++;
        const key = decodeURIComponent(url.pathname.slice("/ci-blob/".length));
        const contentType = isReservedIncidentEvidenceKey(key) ? "application/pdf" : isReservedProfilePhotoKey(key) ? "image/png" : null;
        if (!contentType || req.headers["content-type"] !== contentType) {
          res.writeHead(400); res.end(); return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          const part = Buffer.from(chunk);
          size += part.length;
          if (size > 1024 * 1024) throw new Error("Synthetic object over 1 MiB.");
          chunks.push(part);
        }
        objects.set(key, { bytes: Buffer.concat(chunks), contentType });
        if (mode === "deactivate_team_during_put") {
          if (!teamId) throw new Error("Missing disposable team.");
          await conn.execute("UPDATE teams SET active=FALSE WHERE id=?", [teamId]);
        }
        if (mode === "revoke_during_put") {
          if (!userId) throw new Error("Missing disposable user.");
          await revokeAllLocalAuthSessions(userId);
        }
        // Modify grants independently of the session registry during actual
        // HTTP I/O. A fresh publish transaction must observe these changes.
        if (mode === "revoke_grant_during_put") {
          if (!uploadRoleId) throw new Error("Missing disposable upload role.");
          await conn.execute("DELETE FROM role_permissions WHERE role_id=?", [uploadRoleId]);
        }
        if (mode === "change_grant_scope_during_put") {
          await conn.execute("UPDATE user_role_assignments SET organization_id=?, team_id=? WHERE user_id=? AND role_id=?",
            [otherOrganizationId, unrelatedTeamId, userId, uploadRoleId]);
        }
        if (mode === "expire_grant_during_put") {
          await conn.execute("UPDATE user_role_assignments SET expires_at=NOW()-INTERVAL 1 MINUTE WHERE user_id=? AND role_id=?", [userId, uploadRoleId]);
        }
        if (mode === "deactivate_org_during_put") {
          await conn.execute("UPDATE organizations SET active=FALSE WHERE id=?", [organizationId]);
        }
        if (mode === "transfer_tenant_during_put") {
          await conn.execute("UPDATE teams SET organization_id=? WHERE id=?", [otherOrganizationId, teamId]);
          await conn.execute("UPDATE incident_tenant_scopes SET organization_id=? WHERE incident_id=?", [otherOrganizationId, incidentId]);
          await conn.execute("UPDATE user_role_assignments SET organization_id=? WHERE user_id=? AND role_id=?", [otherOrganizationId,userId,uploadRoleId]);
        }
        if (mode === "reassign_during_put") {
          const [replacement] = await conn.execute<ResultSetHeader>(
            "INSERT INTO incident_assignments (incident_id, team_id, dispatched_by_user_id, claimed_by_user_id, assignment_status, accepted_at) VALUES (?, ?, ?, ?, 'aceita', NOW())",
            [incidentId, teamId, userId, userId],
          );
          replacementAssignmentId = replacement.insertId;
        }
        if (mode === "put_503_after_store")
          { res.writeHead(503); res.end("synthetic provider failure after object persistence"); return; }
        res.writeHead(200); res.end();
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/storage/presign/get") {
        readPresignRequests++;
        if (req.headers.authorization !== `Bearer ${CI_KEY}`) {
          res.writeHead(401); res.end(); return;
        }
        const key = url.searchParams.get("path");
        if (!key || (!isReservedIncidentEvidenceKey(key) &&
          !/^profile-photos\/\d+\/[0-9a-f-]{36}\.png$/.test(key))) {
          res.writeHead(400); res.end(); return;
        }
        // The presign endpoint may return a URL even when the object is absent.
        // Only the subsequent GET indicates whether the bytes exist.
        const token = randomUUID();
        signedGetTokens.set(token, { key, expiresAt: Date.now() + 30_000 });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ url: STORE_ORIGIN + "/ci-download/" + token }));
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/ci-download/")) {
        readObjectRequests++;
        const token = url.pathname.slice("/ci-download/".length);
        const signed = signedGetTokens.get(token);
        if (!signed || Date.now() > signed.expiresAt) {
          res.writeHead(403); res.end(); return;
        }
        const object = objects.get(signed.key);
        if (!object) { res.writeHead(404); res.end(); return; }
        const change = duringGet;
        duringGet = undefined;
        if (change) await change();
        res.writeHead(200, {
          "content-type": object.contentType,
          "content-length": String(object.bytes.length),
          "cache-control": "no-store",
        });
        res.end(object.bytes);
        return;
      }
      if (req.method === "DELETE") {
        deleteRequests++;
        res.writeHead(405); res.end(); return;
      }
      // Unknown methods and paths are never permitted.
      res.writeHead(405); res.end();
    } catch {
      res.writeHead(500); res.end("synthetic provider error");
    }
  });

  try {
    const [dbName] = await conn.query<RowDataPacket[]>("SELECT DATABASE() AS current_database, VERSION() AS mysql_version");
    assert.equal(dbName[0]?.current_database, "dispatch_auth_ci");
    assert.match(String(dbName[0]?.mysql_version), /^8\.4\./);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(8765, "127.0.0.1", resolve);
    });
    serverStarted = true;

    const username = "store_ci_" + randomUUID().replaceAll("-", "").slice(0, 16);
    const passwordHash = await hashLocalPassword("local-http-test-" + randomUUID());
    const [user] = await conn.execute<ResultSetHeader>(
      "INSERT INTO users (openId, username, password_hash, loginMethod) VALUES (?, ?, ?, 'local_password')",
      ["local:" + username, username, passwordHash],
    );
    userId = user.insertId;
    const [org] = await conn.execute<ResultSetHeader>(
      "INSERT INTO organizations (code, name) VALUES (?, 'Disposable storage organization')",
      ["ST" + randomUUID().replaceAll("-", "").slice(0, 20)],
    );
    organizationId = org.insertId;
    const [otherOrg] = await conn.execute<ResultSetHeader>(
      "INSERT INTO organizations (code, name) VALUES (?, 'Other storage organization')",
      ["ST" + randomUUID().replaceAll("-", "").slice(0, 20)],
    );
    otherOrganizationId = otherOrg.insertId;
    const [team] = await conn.execute<ResultSetHeader>(
      "INSERT INTO teams (code, name, agency, organization_id) VALUES (?, 'Disposable storage team', 'CI', ?)",
      ["ST" + randomUUID().replaceAll("-", "").slice(0, 20), organizationId],
    );
    teamId = team.insertId;
    await conn.execute(
      "UPDATE users SET operational_role = 'agente', teamId = ? WHERE id = ?",
      [teamId, userId],
    );
    const [incident] = await conn.execute<ResultSetHeader>(
      "INSERT INTO incidents (code, incident_status, incident_priority, category, incident_origin, description, address, latitude, longitude, assigned_team_id, created_by_user_id) VALUES (?, 'aceita', 'media', 'Evidence CI', 'central', 'HTTP provider contract smoke', 'Local disposable CI address', '-27.0', '-48.0', ?, ?)",
      ["ST" + randomUUID().replaceAll("-", "").slice(0, 20), teamId, userId],
    );
    incidentId = incident.insertId;
    await conn.execute("INSERT INTO incident_tenant_scopes (incident_id, organization_id) VALUES (?, ?)", [incidentId, organizationId]);
    // The incident is seeded as accepted, so create the corresponding
    // assignment ownership required by the operational evidence contract.
    await conn.execute(
      "INSERT INTO incident_assignments (incident_id, team_id, dispatched_by_user_id, claimed_by_user_id, assignment_status, accepted_at) VALUES (?, ?, ?, ?, 'aceita', NOW())",
      [incidentId, teamId, userId, userId],
    );
    const token = await createLocalSessionToken(userId, passwordHash);
    const identity = await verifyLocalSessionToken(token);
    assert.ok(identity);
    const app = express();
    registerStorageProxy(app);
    proxyServer = await new Promise<Server>((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      listener.once("error", reject);
    });
    const proxyAddress = proxyServer.address();
    if (!proxyAddress || typeof proxyAddress === "string")
      throw new Error("Invalid isolated storage proxy address.");
    proxyOrigin = `http://127.0.0.1:${proxyAddress.port}`;
    const sessionCookie = `${COOKIE_NAME}=${token}`;
    // A second, valid session in a different team must not read the object.
    const [unrelatedTeam] = await conn.execute<ResultSetHeader>(
      "INSERT INTO teams (code, name, agency, organization_id) VALUES (?, 'Unrelated CI team', 'CI', ?)",
      ["ST" + randomUUID().replaceAll("-", "").slice(0, 20), otherOrganizationId],
    );
    unrelatedTeamId = unrelatedTeam.insertId;
    const outsiderLogin = "store_ci_" + randomUUID().replaceAll("-", "").slice(0, 16);
    const [outsider] = await conn.execute<ResultSetHeader>(
      "INSERT INTO users (openId, username, password_hash, loginMethod, operational_role, teamId) VALUES (?, ?, ?, 'local_password', 'agente', ?)",
      ["local:" + outsiderLogin, outsiderLogin, passwordHash, unrelatedTeamId],
    );
    unrelatedUserId = outsider.insertId;
    const otherToken = await createLocalSessionToken(unrelatedUserId, passwordHash);
    const unrelatedCookie = `${COOKIE_NAME}=${otherToken}`;
    const proxyPath = (key: string) =>
      proxyOrigin + "/manus-storage/" + key;

    const input = {
      incidentId, actorUserId: userId, teamId,
      contentType: "application/pdf",
      dataBase64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
      session: identity, expectedTenantId: organizationId,
    };
    async function rows() {
      const [result] = await conn.execute<RowDataPacket[]>(
        "SELECT attempt_id, state, storage_key, evidence_id FROM incident_evidence_upload_attempts WHERE actor_user_id = ? ORDER BY created_at, attempt_id",
        [userId],
      );
      return result;
    }
    async function checkNoExtraEvidence(expected: number) {
      const [result] = await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM incident_evidence WHERE incident_id = ?",
        [incidentId],
      );
      assert.equal(Number(result[0]?.total), expected);
    }

    // A revoked latest dispatch cannot inherit ownership from historical acceptance.
    const [revokedAssignment] = await conn.execute<ResultSetHeader>(
      "INSERT INTO incident_assignments (incident_id, team_id, dispatched_by_user_id, claimed_by_user_id, assignment_status, accepted_at) VALUES (?, ?, ?, ?, 'cancelada', NOW())",
      [incidentId, teamId, userId, userId],
    );
    try {
      await assert.rejects(addIncidentEvidence({...input, fileName:"revoked-latest.pdf"}), /Despacho sem atribuição aceita/);
      assert.equal(presignRequests, 0);
      assert.equal(putRequests, 0);
      assert.equal((await rows()).length, 0);
      await checkNoExtraEvidence(0);
    } finally {
      await conn.execute("DELETE FROM incident_assignments WHERE id=?", [revokedAssignment.insertId]);
    }

    const successful = await addIncidentEvidence({
      ...input, fileName: "http-success.pdf",
    });
    assert.ok(successful.id > 0);
    assert.equal(presignRequests, 1);
    assert.equal(putRequests, 1);
    const afterSuccess = await rows();
    assert.equal(afterSuccess.length, 1);
    assert.equal(afterSuccess[0]?.state, "committed");
    assert.equal(afterSuccess[0]?.evidence_id, successful.id);
    const saved = objects.get(String(afterSuccess[0]?.storage_key));
    assert.ok(saved);
    assert.equal(saved.contentType, "application/pdf");
    assert.deepEqual(saved.bytes, Buffer.from(input.dataBase64, "base64"));
    const digest=createHash("sha256").update(saved.bytes).digest("hex");
    const [auditDigest]=await conn.execute<RowDataPacket[]>(
      "SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data,'$.contentSha256')) AS digest FROM audit_logs WHERE resource_type='incident_evidence' AND resource_id=? AND action='create'",
      [successful.id],
    );
    const [eventDigest]=await conn.execute<RowDataPacket[]>(
      "SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.contentSha256')) AS digest FROM incident_events WHERE incident_id=? AND event_type='evidence_added'",
      [incidentId],
    );
    assert.equal(auditDigest.length,1);
    assert.equal(eventDigest.length,1);
    assert.equal(auditDigest[0]?.digest,digest);
    assert.equal(eventDigest[0]?.digest,digest);
    // Real HTTP GET round-trip via the existing production signing helper.
    // The signed URL stays inside this process, never in a tRPC response.
    const signedRead = await storageGetSignedUrl(String(afterSuccess[0].storage_key));
    assert.equal(new URL(signedRead).origin, STORE_ORIGIN);
    const readResponse = await fetch(signedRead, { redirect: "manual" });
    assert.equal(readResponse.status, 200);
    assert.equal(readResponse.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await readResponse.arrayBuffer()), saved.bytes);

    // The actual application's private proxy authorizes a committed reference
    // and returns exactly the verified bytes without disclosing provider URLs.
    const referenceKey = String(afterSuccess[0].storage_key);
    const unsignedBeforeProxy = readPresignRequests;
    const anonymousProxy = await fetch(proxyPath(referenceKey), { redirect: "manual" });
    assert.equal(anonymousProxy.status, 401);
    assert.equal(readPresignRequests, unsignedBeforeProxy);
    const authorizedProxy = await fetch(proxyPath(referenceKey), {
      headers: { cookie: sessionCookie },
      redirect: "manual",
    });
    assert.equal(authorizedProxy.status, 200);
    assert.equal(authorizedProxy.headers.get("cache-control"), "no-store");
    assert.equal(authorizedProxy.headers.get("location"), null);
    assert.equal(authorizedProxy.headers.get("x-content-type-options"), "nosniff");
    assert.equal(authorizedProxy.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await authorizedProxy.arrayBuffer()), saved.bytes);

    const download = () => fetch(proxyPath(referenceKey), {
      headers: { cookie: sessionCookie }, redirect: "manual",
    });
    // Keep file length and media type unchanged: size checks alone are insufficient.
    const changed = Buffer.from(saved.bytes);
    changed[changed.length - 1] ^= 1;
    for (const bad of [
      { ...saved, bytes: changed },
      { ...saved, bytes: saved.bytes.subarray(0, saved.bytes.length - 1) },
      { ...saved, bytes: Buffer.concat([saved.bytes, Buffer.from("extra")]) },
      { ...saved, contentType: "text/html" },
    ]) {
      objects.set(referenceKey, bad);
      const denied = await download();
      assert.equal(denied.status, 502);
      assert.equal(denied.headers.get("location"), null);
      assert.equal(denied.headers.get("cache-control"), "no-store");
      assert.equal(await denied.text(), "Evidence download could not be verified");
    }
    objects.delete(referenceKey);
    assert.equal((await download()).status, 502);
    objects.set(referenceKey, saved);

    // A corrupted or absent event digest must not silently downgrade download.
    const initialReview=await listEvidenceIntegrityReview({afterId:successful.id-1,pageSize:1});
    assert.deepEqual(initialReview.rows,[{id:successful.id,incidentId,reason:"matching_historical_digest",requiresManualReview:false}]);
    const beforeMetadataDenial = readPresignRequests;
    await conn.execute(
      "UPDATE incident_events SET metadata=JSON_SET(metadata,'$.contentSha256',?) WHERE incident_id=? AND event_type='evidence_added'",
      ["0".repeat(64), incidentId],
    );
    assert.equal((await download()).status, 409);
    await conn.execute(
      "UPDATE incident_events SET metadata=JSON_REMOVE(metadata,'$.contentSha256') WHERE incident_id=? AND event_type='evidence_added'",
      [incidentId],
    );
    assert.equal((await download()).status, 409);
    await conn.execute(
      "UPDATE audit_logs SET after_data=JSON_REMOVE(after_data,'$.contentSha256') WHERE resource_type='incident_evidence' AND resource_id=? AND action='create'",
      [successful.id],
    );
    const legacy=await listEvidenceIntegrityReview({afterId:successful.id-1,pageSize:1});
    assert.deepEqual(legacy.rows,[{id:successful.id,incidentId,reason:"legacy_digest_unavailable",requiresManualReview:true}]);
    assert.equal((await download()).status,409);
    assert.equal(readPresignRequests, beforeMetadataDenial);
    await conn.execute(
      "UPDATE audit_logs SET after_data=JSON_SET(after_data,'$.contentSha256',?) WHERE resource_type='incident_evidence' AND resource_id=? AND action='create'",
      [digest,successful.id],
    );
    await conn.execute(
      "UPDATE incident_events SET metadata=JSON_SET(metadata,'$.contentSha256',?) WHERE incident_id=? AND event_type='evidence_added'",
      [digest, incidentId],
    );
    const restored = await download();
    assert.equal(restored.status, 200);
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()), saved.bytes);

    const signBeforeWrongTeam = readPresignRequests;
    const outsideScope = await fetch(proxyPath(referenceKey), {
      headers: { cookie: unrelatedCookie }, redirect: "manual",
    });
    assert.equal(outsideScope.status, 403,
      "a live session from another team must be denied by the real proxy");
    assert.equal(readPresignRequests, signBeforeWrongTeam,
      "out-of-scope access must be denied before generating a signed URL");

    // A foreign selector is denied even for the owning agent; browser links
    // without a selector must continue to work for the real owner.
    const wrongSelector = await fetch(proxyPath(referenceKey), { headers: { cookie: sessionCookie, "x-organization-id": String(otherOrganizationId) }, redirect: "manual" });
    assert.equal(wrongSelector.status, 403);
    // Mutating a team association cannot transfer ownership of evidence.
    await conn.execute("UPDATE teams SET organization_id=? WHERE id=?", [otherOrganizationId, teamId]);
    try { assert.equal((await download()).status, 403); }
    finally { await conn.execute("UPDATE teams SET organization_id=? WHERE id=?", [organizationId, teamId]); }
    await conn.execute("UPDATE organizations SET active=FALSE WHERE id=?", [organizationId]);
    try { assert.equal((await download()).status, 403); }
    finally { await conn.execute("UPDATE organizations SET active=TRUE WHERE id=?", [organizationId]); }
    await conn.execute("DELETE FROM incident_tenant_scopes WHERE incident_id=?", [incidentId]);
    try { assert.equal((await download()).status, 404); }
    finally { await conn.execute("INSERT INTO incident_tenant_scopes (incident_id, organization_id) VALUES (?, ?)", [incidentId, organizationId]); }
    // Give the unrelated actor a supervisor role scoped to the evidence team,
    // not the whole organization. A historical unassigned incident is not
    // authorized by that team grant, even though occurrences.view is present.
    await conn.execute("UPDATE users SET operational_role='supervisor' WHERE id=?", [unrelatedUserId]);
    const [role] = await conn.execute<ResultSetHeader>("INSERT INTO access_roles (code, name, role_scope) VALUES (?, 'Disposable storage scope', 'equipe')", ["storage_scope_" + randomUUID().replaceAll("-", "")]);
    scopedRoleId = role.insertId;
    await conn.execute("INSERT IGNORE INTO access_permissions (code, resource, action) VALUES ('occurrences.view', 'occurrences', 'view')");
    await conn.execute("INSERT INTO role_permissions (role_id, permission_id) SELECT ?, id FROM access_permissions WHERE code='occurrences.view'", [scopedRoleId]);
    await conn.execute("INSERT INTO user_role_assignments (user_id, role_id, organization_id, team_id, active_user_id) VALUES (?, ?, ?, ?, ?)", [unrelatedUserId, scopedRoleId, organizationId, teamId, unrelatedUserId]);
    const scopedDownload = () => fetch(proxyPath(referenceKey), { headers: { cookie: unrelatedCookie }, redirect: "manual" });
    // The exact scoped team is allowed before the association is removed.
    const scopeAccepted = await scopedDownload();
    assert.equal(scopeAccepted.status, 200);
    await scopeAccepted.arrayBuffer();
    const beforeUnassigned = readPresignRequests;
    await conn.execute("UPDATE incidents SET assigned_team_id=NULL WHERE id=?", [incidentId]);
    try {
      assert.equal((await scopedDownload()).status, 403);
      assert.equal(readPresignRequests, beforeUnassigned);
      // A genuine organization-wide grant still permits this read.
      await conn.execute("UPDATE access_roles SET role_scope='organizacao' WHERE id=?", [scopedRoleId]);
      await conn.execute("UPDATE user_role_assignments SET team_id=NULL WHERE user_id=? AND role_id=?", [unrelatedUserId, scopedRoleId]);
      const whole = await scopedDownload();
      assert.equal(whole.status, 200);
      assert.deepEqual(Buffer.from(await whole.arrayBuffer()), saved.bytes);
    } finally {
      await conn.execute("UPDATE incidents SET assigned_team_id=? WHERE id=?", [teamId, incidentId]);
    }
    assert.equal(beforeUnassigned, signBeforeWrongTeam + 1, "only the authorized scoped read may contact the provider before unassigned denial");
    console.log("PASS: evidence ownership, tenant mismatch, moved team, inactive tenant, unmapped reference and team-vs-organization grants enforced before storage.");
    // Revoke current access after preauthorization while valid object bytes
    // are being fetched. Neither the redirect nor attachment headers/bytes
    // may escape after a committed authorization or reference change.
    const scopedIdentity = await verifyLocalSessionToken(otherToken);
    assert.ok(scopedIdentity);
    const rejectDuringRead = async (request:()=>Promise<Response>, change:()=>Promise<unknown>,
      restore:()=>Promise<unknown>, status:number) => {
      const before = [readPresignRequests,readObjectRequests];
      let fired = false;
      duringGet = async () => { fired = true; await change(); };
      try {
        const response = await request();
        assert.ok(fired,"mutation must execute inside the provider GET");
        assert.deepEqual([readPresignRequests,readObjectRequests],[before[0]+1,before[1]+1]);
        assert.equal(response.status,status);
        assert.equal(response.headers.get("location"),null);
        assert.equal(response.headers.get("content-disposition"),null);
        assert.equal(response.headers.get("cache-control"),"no-store");
        assert.notEqual(response.headers.get("content-type"),"application/pdf");
        assert.ok(!Buffer.from(await response.arrayBuffer()).equals(saved.bytes));
      } finally {
        duringGet = undefined;
        await restore();
      }
    };
    await rejectDuringRead(scopedDownload,
      () => conn.execute("DELETE FROM role_permissions WHERE role_id=?",[scopedRoleId]),
      () => conn.execute("INSERT INTO role_permissions (role_id,permission_id) SELECT ?,id FROM access_permissions WHERE code='occurrences.view'",[scopedRoleId]),403);
    assert.equal(await isLocalAuthSessionActive(scopedIdentity),true);
    await rejectDuringRead(scopedDownload,
      () => conn.execute("UPDATE user_role_assignments SET organization_id=? WHERE user_id=? AND role_id=?",[otherOrganizationId,unrelatedUserId,scopedRoleId]),
      () => conn.execute("UPDATE user_role_assignments SET organization_id=? WHERE user_id=? AND role_id=?",[organizationId,unrelatedUserId,scopedRoleId]),403);
    await rejectDuringRead(scopedDownload,
      () => conn.execute("UPDATE user_role_assignments SET expires_at=NOW()-INTERVAL 1 MINUTE WHERE user_id=? AND role_id=?",[unrelatedUserId,scopedRoleId]),
      () => conn.execute("UPDATE user_role_assignments SET expires_at=NULL WHERE user_id=? AND role_id=?",[unrelatedUserId,scopedRoleId]),403);
    await rejectDuringRead(scopedDownload,
      () => conn.execute("UPDATE organizations SET active=FALSE WHERE id=?",[organizationId]),
      () => conn.execute("UPDATE organizations SET active=TRUE WHERE id=?",[organizationId]),403);
    assert.equal(await isLocalAuthSessionActive(scopedIdentity),true);
    await rejectDuringRead(download,
      async () => {
        await conn.execute("UPDATE teams SET organization_id=? WHERE id=?",[otherOrganizationId,teamId]);
        await conn.execute("UPDATE incident_tenant_scopes SET organization_id=? WHERE incident_id=?",[otherOrganizationId,incidentId]);
      },
      async () => {
        await conn.execute("UPDATE teams SET organization_id=? WHERE id=?",[organizationId,teamId]);
        await conn.execute("UPDATE incident_tenant_scopes SET organization_id=? WHERE incident_id=?",[organizationId,incidentId]);
      },403);
    await rejectDuringRead(download,
      () => conn.execute("UPDATE incidents SET assigned_team_id=? WHERE id=?",[unrelatedTeamId,incidentId]),
      () => conn.execute("UPDATE incidents SET assigned_team_id=? WHERE id=?",[teamId,incidentId]),403);
    await rejectDuringRead(download,
      () => conn.execute("UPDATE incident_evidence SET file_name='changed.pdf' WHERE id=?",[successful.id]),
      () => conn.execute("UPDATE incident_evidence SET file_name='http-success.pdf' WHERE id=?",[successful.id]),403);
    await rejectDuringRead(download,
      () => conn.execute("UPDATE incident_events SET metadata=JSON_SET(metadata,'$.contentSha256',?) WHERE incident_id=? AND event_type='evidence_added'",["0".repeat(64),incidentId]),
      () => conn.execute("UPDATE incident_events SET metadata=JSON_SET(metadata,'$.contentSha256',?) WHERE incident_id=? AND event_type='evidence_added'",[digest,incidentId]),409);
    // Positive control after policy/metadata restoration; then revoke a
    // distinct reader's session without affecting the subsequent PUT tests.
    const recoveredRead = await scopedDownload();
    assert.equal(recoveredRead.status,200);
    assert.deepEqual(Buffer.from(await recoveredRead.arrayBuffer()),saved.bytes);
    await rejectDuringRead(scopedDownload,
      () => revokeAllLocalAuthSessions(unrelatedUserId!),
      async () => {},401);
    assert.equal(await isLocalAuthSessionActive(scopedIdentity),false);
    console.log("PASS: after real evidence GET, current session, grants, scope, expiry, active tenant, incident team, original tenant, reference and integrity revalidated; no attachment or evidence bytes on denial.");


    // Test signature expiration behavior of the CI fake provider without
    // waiting for the TTL; this does not assert Forge's real expiration.
    const issuedToken = new URL(signedRead).pathname.slice("/ci-download/".length);
    const issued = signedGetTokens.get(issuedToken);
    assert.ok(issued);
    issued.expiresAt = Date.now() - 1000;
    assert.equal((await fetch(signedRead)).status, 403,
      "the disposable signed GET token must not remain valid after expiry");

    const deniedPresign = await fetch(
      STORE_ORIGIN + "/v1/storage/presign/get?path=" +
      encodeURIComponent(String(afterSuccess[0].storage_key)),
    );
    assert.equal(deniedPresign.status, 401);
    assert.equal((await fetch(STORE_ORIGIN + "/ci-download/" + randomUUID())).status, 403,
      "unsigned direct reads must not expose a stored object");
    await checkNoExtraEvidence(1);

    mode = "presign_503";
    await assert.rejects(
      addIncidentEvidence({ ...input, fileName: "http-presign-503.pdf" }),
      /Storage presign failed \(503\)/,
    );
    const afterPresign = await rows();
    assert.equal(afterPresign.length, 2);
    const presignFailure = afterPresign.find(row =>
      String(row.storage_key).endsWith("-http-presign-503.pdf"));
    assert.equal(presignFailure?.state, "cleanup_required");
    assert.equal(objects.has(String(presignFailure?.storage_key)), false);
    const signedMissing = await storageGetSignedUrl(String(presignFailure!.storage_key));
    assert.equal((await fetch(signedMissing)).status, 404,
      "presigned URL is not proof that remote object exists");
    assert.equal(putRequests, 1);
    const signBeforeOrphan = readPresignRequests;
    const orphanProxy = await fetch(proxyPath(String(presignFailure!.storage_key)), {
      headers: { cookie: sessionCookie }, redirect: "manual",
    });
    assert.equal(orphanProxy.status, 404);
    assert.equal(readPresignRequests, signBeforeOrphan,
      "uncommitted reservations must never yield signed redirect URLs");
    await checkNoExtraEvidence(1);

    mode = "put_503_after_store";
    await assert.rejects(
      addIncidentEvidence({ ...input, fileName: "http-put-503.pdf" }),
      /Storage upload failed \(503\)/,
    );
    const afterPutFailure = await rows();
    assert.equal(afterPutFailure.length, 3);
    const persistedOrphan = afterPutFailure.find(row =>
      String(row.storage_key).endsWith("-http-put-503.pdf"));
    assert.equal(persistedOrphan?.state, "cleanup_required");
    assert.ok(objects.has(String(persistedOrphan?.storage_key)),
      "HTTP provider can persist bytes yet report failure; ledger must retain orphan");
    const signedOrphan = await storageGetSignedUrl(String(persistedOrphan!.storage_key));
    const orphanGet = await fetch(signedOrphan);
    assert.equal(orphanGet.status, 200, "a failed PUT can leave retrievable bytes");
    assert.deepEqual(Buffer.from(await orphanGet.arrayBuffer()),
      Buffer.from(input.dataBase64, "base64"));
    const afterFailedPutSignCount = readPresignRequests;
    const failedPutProxy = await fetch(proxyPath(String(persistedOrphan!.storage_key)), {
      headers: { cookie: sessionCookie }, redirect: "manual",
    });
    assert.equal(failedPutProxy.status, 404);
    assert.equal(readPresignRequests, afterFailedPutSignCount,
      "a remotely stored orphan must not bypass the DB evidence reference");
    await checkNoExtraEvidence(1);

    // Disable the team DURING a real HTTP PUT, after durable reservation.
    // The post-PUT transaction must refuse publishing even though the bytes exist.
    mode = "deactivate_team_during_put";
    await assert.rejects(addIncidentEvidence({...input,fileName:"http-team-disabled.pdf"}), /Equipe inativa/);
    const afterTeamDisabled=await rows();
    assert.equal(afterTeamDisabled.length,4);
    const disabledUpload=afterTeamDisabled.find(row=>String(row.storage_key).endsWith("-http-team-disabled.pdf"));
    assert.equal(disabledUpload?.state,"cleanup_required");
    assert.ok(objects.has(String(disabledUpload?.storage_key)));
    const beforeDisabledRequests=presignRequests;
    await assert.rejects(addIncidentEvidence({...input,fileName:"http-team-replay.pdf"}), /Equipe inativa/);
    assert.equal(presignRequests,beforeDisabledRequests);
    assert.equal((await rows()).length,4);
    await checkNoExtraEvidence(1);
    await conn.execute("UPDATE teams SET active=TRUE WHERE id=?",[teamId]);

    mode = "revoke_during_put";
    await assert.rejects(
      addIncidentEvidence({ ...input, fileName: "http-revoked.pdf" }),
    );
    const afterRevoke = await rows();
    assert.equal(afterRevoke.length, 5);
    const revokedUpload = afterRevoke.find(row =>
      String(row.storage_key).endsWith("-http-revoked.pdf"));
    assert.equal(revokedUpload?.state, "cleanup_required");
    assert.ok(objects.has(String(revokedUpload?.storage_key)));
    await checkNoExtraEvidence(1);

    const presignBeforeRejected = presignRequests;
    await assert.rejects(
      addIncidentEvidence({ ...input, fileName: "http-replay.pdf" }),
    );
    assert.equal(presignRequests, presignBeforeRejected,
      "revoked JWT must be rejected before contacting provider");
    assert.equal((await rows()).length, 5, "revoked request cannot create a new reservation");
    const signBeforeRevoked = readPresignRequests;
    const revokedProxy = await fetch(proxyPath(referenceKey), {
      headers: { cookie: sessionCookie }, redirect: "manual",
    });
    assert.equal(revokedProxy.status, 401);
    assert.equal(readPresignRequests, signBeforeRevoked,
      "revoked JWT must not cause the storage proxy to sign a download URL");

    const recoveryRows = (await rows()).filter(row => row.state === "cleanup_required");
    assert.equal(recoveryRows.length, 4);
    // Synthetic rows exercise every filter without contacting the provider.
    const synthetic = [];
    for (const [state, minutesAgo] of [["reserved", 16], ["reserved", 1], ["committed", 1]] as const) {
      const attempt = randomUUID();
      const key = "incident-evidence/" + incidentId + "/" + userId + "/" + attempt + "-synthetic.pdf";
      await conn.execute(
        "INSERT INTO incident_evidence_upload_attempts (attempt_id, storage_key, incident_id, actor_user_id, team_id, state, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW() - INTERVAL ? MINUTE)",
        [attempt, key, incidentId, userId, teamId, state, minutesAgo],
      );
      synthetic.push({ attempt, key });
    }
    const beforeReview = await rows();
    const providerCounts = [presignRequests, putRequests, readPresignRequests, readObjectRequests, deleteRequests];
    const report = await listEvidenceReconciliationCandidates({ page: 1, pageSize: 100 });
    const own = report.rows.filter(row => row.actorUserId === userId);
    assert.equal(own.length, 6);
    assert.equal(own.filter(row => row.reason === "cleanup_pending_review").length, 4);
    assert.ok(own.some(row => row.attemptId === synthetic[0].attempt && row.reason === "stale_upload_reservation"));
    assert.ok(own.some(row => row.attemptId === synthetic[2].attempt && row.reason === "missing_evidence_reference"));
    assert.ok(!own.some(row => row.attemptId === synthetic[1].attempt));
    assert.ok(own.every(row => !Object.hasOwn(row, "storageKey") && !Object.hasOwn(row, "url")));
    for (const row of beforeReview) assert.ok(!JSON.stringify(report).includes(String(row.storage_key)));
    const filtered = await listEvidenceReconciliationCandidates({ page: 1, pageSize: 100, state: "stale_reserved" });
    assert.ok(filtered.rows.some(row => row.attemptId === synthetic[0].attempt));
    assert.ok(filtered.rows.every(row => row.reason === "stale_upload_reservation"));
    const missing = await listEvidenceReconciliationCandidates({ page: 1, pageSize: 100, state: "missing_reference" });
    assert.ok(missing.rows.some(row => row.attemptId === synthetic[2].attempt));
    assert.ok(missing.rows.every(row => row.reason === "missing_evidence_reference"));
    const first = await listEvidenceReconciliationCandidates({ page: 1, pageSize: 1 });
    const second = await listEvidenceReconciliationCandidates({ page: 2, pageSize: 1 });
    assert.equal(first.total, report.total);
    assert.equal(second.total, report.total);
    assert.equal(first.rows.length, 1);
    assert.equal(second.rows.length, 1);
    assert.notEqual(first.rows[0].attemptId, second.rows[0].attemptId);
    assert.deepEqual(await rows(), beforeReview);
    assert.deepEqual([presignRequests, putRequests, readPresignRequests, readObjectRequests, deleteRequests], providerCounts);
    console.log("PASS: recovery filters, pagination, redaction and read-only MySQL reconciliation.");

    const [events] = await conn.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM incident_events WHERE incident_id = ? AND event_type = 'evidence_added'",
      [incidentId],
    );
    assert.equal(Number(events[0]?.total), 1,
      "only successful HTTP PUT may publish the evidence event");
    assert.equal(objects.size, 4,
      "a failed presign must create no object; ambiguous, disabled-team and revoked PUTs remain local");
    const readOnlySnapshot = objects.size;
    const forbiddenDelete = await fetch(
      STORE_ORIGIN + "/ci-blob/" + encodeURIComponent(String(persistedOrphan!.storage_key)),
      { method: "DELETE" },
    );
    assert.equal(forbiddenDelete.status, 405);
    assert.equal(deleteRequests, 1);
    assert.equal(objects.size, readOnlySnapshot, "deletion must not remove any CI objects");
    assert.ok(readPresignRequests >= 3);
    assert.ok(readObjectRequests >= 4);
    console.log("PASS: loopback HTTP presign/PUT/GET, verified evidence bytes, blocked modified/invalid/missing objects and digest mismatch, SHA-256 in evidence event and audit, denied anonymous reads, missing objects, 503 before/after PUT, concurrent team deactivation/revocation, durable cleanup and no deletion.");

    // Start a fresh valid session after the previous session-revocation test.
    // Use a managed team-scoped role, not legacy-agent fallback.
    const freshToken = await createLocalSessionToken(userId, passwordHash);
    const freshIdentity = await verifyLocalSessionToken(freshToken);
    assert.ok(freshIdentity);
    const [uploadRole] = await conn.execute<ResultSetHeader>(
      "INSERT INTO access_roles (code, name, role_scope) VALUES (?, 'Disposable upload role', 'equipe')",
      ["storage_upload_" + randomUUID().replaceAll("-", "")],
    );
    uploadRoleId = uploadRole.insertId;
    await conn.execute("INSERT INTO user_role_assignments (user_id, role_id, organization_id, team_id, active_user_id) VALUES (?, ?, ?, ?, ?)",
      [userId, uploadRoleId, organizationId, teamId, userId]);
    const grantUpload = () => conn.execute(
      "INSERT INTO role_permissions (role_id, permission_id) SELECT ?, id FROM access_permissions WHERE code='occurrences.view'",
      [uploadRoleId],
    );
    const freshInput = { ...input, session: freshIdentity };
    mode = "success";
    const beforeDeniedReservation = await rows();
    const beforeDeniedProvider = [presignRequests, putRequests];
    await assert.rejects(addIncidentEvidence({ ...freshInput, fileName:"http-no-grant.pdf" }), /Permissão operacional revogada/);
    assert.deepEqual(await rows(), beforeDeniedReservation);
    assert.deepEqual([presignRequests, putRequests], beforeDeniedProvider);
    assert.equal(await isLocalAuthSessionActive(freshIdentity),true);
    await grantUpload();
    // Even the legacy internal call cannot create inaccessible evidence
    // without a committed incident tenant.
    await conn.execute("DELETE FROM incident_tenant_scopes WHERE incident_id=?", [incidentId]);
    try {
      await assert.rejects(addIncidentEvidence({ ...freshInput, expectedTenantId:undefined, fileName:"http-no-tenant.pdf" }), /tenant autorizado/);
      assert.deepEqual(await rows(), beforeDeniedReservation);
      assert.deepEqual([presignRequests, putRequests], beforeDeniedProvider);
    } finally {
      await conn.execute("INSERT INTO incident_tenant_scopes (incident_id, organization_id) VALUES (?, ?)", [incidentId, organizationId]);
    }
    const managedWrite=await addIncidentEvidence({ ...freshInput, fileName:"http-managed-ok.pdf" });
    assert.ok(managedWrite.id>0);
    await checkNoExtraEvidence(2);
    const countSideEffects = async () => {
      const [eventRows]=await conn.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM incident_events WHERE incident_id=? AND event_type='evidence_added'",[incidentId]);
      const [auditRows]=await conn.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM audit_logs WHERE actor_user_id=? AND resource_type='incident_evidence' AND action='create'",[userId]);
      return [Number(eventRows[0]?.total),Number(auditRows[0]?.total)];
    };
    const stableSideEffects = await countSideEffects();
    assert.deepEqual(stableSideEffects,[2,2]);
    const rejectAfterPut = async (nextMode:Mode, fileName:string, reason:RegExp, implicitTenant=false) => {
      mode = nextMode;
      const beforeRows=await rows();
      const beforeProvider=[presignRequests,putRequests];
      await assert.rejects(addIncidentEvidence({ ...freshInput, ...(implicitTenant?{expectedTenantId:undefined}:{}), fileName }),reason);
      const afterRows=await rows();
      assert.equal(afterRows.length,beforeRows.length+1);
      const record=afterRows.find(row=>String(row.storage_key).endsWith("-"+fileName));
      assert.equal(record?.state,"cleanup_required");
      assert.equal(record?.evidence_id,null);
      assert.ok(objects.has(String(record?.storage_key)));
      assert.deepEqual([presignRequests,putRequests],[beforeProvider[0]+1,beforeProvider[1]+1]);
      assert.equal(await isLocalAuthSessionActive(freshIdentity),true,"RBAC must fail despite a valid session");
      await checkNoExtraEvidence(2);
      assert.deepEqual(await countSideEffects(),stableSideEffects);
    };
    await rejectAfterPut("revoke_grant_during_put","http-grant-revoked.pdf",/Permissão operacional revogada/);
    await grantUpload();
    try { await rejectAfterPut("change_grant_scope_during_put","http-grant-moved.pdf",/Escopo operacional revogado/); }
    finally { await conn.execute("UPDATE user_role_assignments SET organization_id=?, team_id=? WHERE user_id=? AND role_id=?", [organizationId,teamId,userId,uploadRoleId]); }
    try { await rejectAfterPut("expire_grant_during_put","http-grant-expired.pdf",/Permissão operacional revogada/); }
    finally { await conn.execute("UPDATE user_role_assignments SET expires_at=NULL WHERE user_id=? AND role_id=?", [userId,uploadRoleId]); }
    try { await rejectAfterPut("deactivate_org_during_put","http-org-disabled.pdf",/Organização operacional inativa/); }
    finally { await conn.execute("UPDATE organizations SET active=TRUE WHERE id=?", [organizationId]); }
    // All the new tenant's associations and grants are internally consistent,
    // but a reservation made in the old tenant must not move with the team.
    try { await rejectAfterPut("transfer_tenant_during_put","http-tenant-transferred.pdf",/tenant autorizado/,true); }
    finally {
      await conn.execute("UPDATE teams SET organization_id=? WHERE id=?", [organizationId,teamId]);
      await conn.execute("UPDATE incident_tenant_scopes SET organization_id=? WHERE incident_id=?", [organizationId,incidentId]);
      await conn.execute("UPDATE user_role_assignments SET organization_id=? WHERE user_id=? AND role_id=?", [organizationId,userId,uploadRoleId]);
    }
    // Same agent and team, different assignment: the old reservation cannot publish.
    try { await rejectAfterPut("reassign_during_put", "http-reassigned.pdf", /A atribuição do despacho mudou/); }
    finally {
      if (replacementAssignmentId !== null)
        await conn.execute("DELETE FROM incident_assignments WHERE id=?", [replacementAssignmentId]);
    }
    console.log("PASS: evidence upload revalidates managed grant, team scope, expiration, active organization and original tenant before reservation and publication; denied uploads retain only reconciliation state, no evidence/event/audit.");

    // Photo fixture only in disposable MySQL and loopback storage. No private
    // signed URL should be returned to the browser, even for the owner.
    mode="success";
    const photoKey=`profile-photos/${userId}/${randomUUID()}.png`;
    const replacementKey=`profile-photos/${userId}/${randomUUID()}.png`;
    const photoBytes=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    objects.set(photoKey,{bytes:photoBytes,contentType:"image/png"});
    objects.set(replacementKey,{bytes:photoBytes,contentType:"image/png"});
    await conn.execute("INSERT INTO user_profiles (user_id,avatar_storage_key,avatar_content_type,avatar_updated_at) VALUES (?,?,'image/png',NOW()) ON DUPLICATE KEY UPDATE avatar_storage_key=VALUES(avatar_storage_key),avatar_content_type=VALUES(avatar_content_type),avatar_updated_at=VALUES(avatar_updated_at)",[userId,photoKey]);
    const outsiderPhotoToken=await createLocalSessionToken(unrelatedUserId,passwordHash);
    const ownerPhotoCookie=`${COOKIE_NAME}=${freshToken}`;
    const requestPhoto=(key=photoKey, cookie=ownerPhotoCookie, method="GET")=>fetch(proxyPath(key),{
      headers:cookie?{cookie}:{},method,redirect:"manual",
    });
    const signPhotoBefore=readPresignRequests;
    assert.equal((await requestPhoto(photoKey,"")).status,401);
    assert.equal((await requestPhoto(photoKey,`${COOKIE_NAME}=${outsiderPhotoToken}`)).status,403);
    assert.equal((await requestPhoto(photoKey.toUpperCase())).status,404);
    assert.equal(readPresignRequests,signPhotoBefore);
    const assertPhoto=(response:Response)=> {
      assert.equal(response.status,200);
      assert.equal(response.headers.get("location"),null);
      assert.equal(response.headers.get("content-type"),"image/png");
      assert.equal(response.headers.get("cache-control"),"no-store");
      assert.equal(response.headers.get("x-content-type-options"),"nosniff");
    };
    const goodPhoto=await requestPhoto();
    assertPhoto(goodPhoto);
    assert.deepEqual(Buffer.from(await goodPhoto.arrayBuffer()),photoBytes);
    const headPhoto=await requestPhoto(photoKey,ownerPhotoCookie,"HEAD");
    assertPhoto(headPhoto);
    assert.equal((await headPhoto.arrayBuffer()).byteLength,0);
    const photoReadsBefore=readPresignRequests;
    await conn.execute("INSERT INTO user_profiles (user_id,avatar_storage_key,avatar_content_type,avatar_updated_at) VALUES (?,?,'image/png',NOW()) ON DUPLICATE KEY UPDATE avatar_storage_key=VALUES(avatar_storage_key),avatar_content_type=VALUES(avatar_content_type),avatar_updated_at=VALUES(avatar_updated_at)",[unrelatedUserId,photoKey]);
    try {
      assert.equal((await requestPhoto()).status,404);
      assert.equal(readPresignRequests,photoReadsBefore,"ambiguous owner must be denied before provider I/O");
    } finally { await conn.execute("UPDATE user_profiles SET avatar_storage_key=NULL WHERE user_id=?",[unrelatedUserId]); }

    const rejectDuringPhoto=async(change:()=>Promise<unknown>,restore:()=>Promise<unknown>,status:number,method="GET")=>{
      const before=[readPresignRequests,readObjectRequests];
      let fired=false;
      duringGet=async()=>{fired=true;await change();};
      try {
        const response=await requestPhoto(photoKey,ownerPhotoCookie,method);
        assert.ok(fired,"mutation must occur inside actual photo GET");
        assert.deepEqual([readPresignRequests,readObjectRequests],[before[0]+1,before[1]+1]);
        assert.equal(response.status,status);
        assert.equal(response.headers.get("location"),null);
        assert.equal(response.headers.get("cache-control"),"no-store");
        assert.notEqual(response.headers.get("content-type"),"image/png");
        assert.ok(!Buffer.from(await response.arrayBuffer()).equals(photoBytes));
      } finally {duringGet=undefined;await restore();}
    };
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=? WHERE user_id=?",[replacementKey,userId]),
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=? WHERE user_id=?",[photoKey,userId]),403);
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=? WHERE user_id=?",[photoKey,unrelatedUserId]),
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=NULL WHERE user_id=?",[unrelatedUserId]),403);
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=NULL WHERE user_id=?",[userId]),
      ()=>conn.execute("UPDATE user_profiles SET avatar_storage_key=? WHERE user_id=?",[photoKey,userId]),403,"HEAD");
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE user_profiles SET avatar_content_type='image/jpeg' WHERE user_id=?",[userId]),
      ()=>conn.execute("UPDATE user_profiles SET avatar_content_type='image/png' WHERE user_id=?",[userId]),403);
    const [oldPhotoStamp]=await conn.execute<RowDataPacket[]>("SELECT avatar_updated_at FROM user_profiles WHERE user_id=?",[userId]);
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE user_profiles SET avatar_updated_at=avatar_updated_at+INTERVAL 1 SECOND WHERE user_id=?",[userId]),
      ()=>conn.execute("UPDATE user_profiles SET avatar_updated_at=? WHERE user_id=?",[oldPhotoStamp[0]?.avatar_updated_at,userId]),403);
    await rejectDuringPhoto(
      ()=>conn.execute("UPDATE users SET active=FALSE WHERE id=?",[userId]),
      ()=>conn.execute("UPDATE users SET active=TRUE WHERE id=?",[userId]),403);
    assert.equal(await isLocalAuthSessionActive(freshIdentity),true);
    // Wrong provider bytes and MIME must not reach the browser as an image.
    for(const bad of [{bytes:photoBytes,contentType:"text/html"},{bytes:Buffer.from("<html>"),contentType:"image/png"}]){
      objects.set(photoKey,bad);
      const badPhoto=await requestPhoto();
      assert.equal(badPhoto.status,502);
      assert.equal(badPhoto.headers.get("location"),null);
    }
    objects.set(photoKey,{bytes:photoBytes,contentType:"image/png"});
    const restoredPhoto=await requestPhoto();
    assertPhoto(restoredPhoto);
    assert.deepEqual(Buffer.from(await restoredPhoto.arrayBuffer()),photoBytes);
    // Historical reservations are intentionally nullable; do not invent an
    // expected digest by trusting the same provider that serves the bytes.
    const historicalAttempt = randomUUID();
    await conn.execute("INSERT INTO profile_photo_upload_attempts (attempt_id,storage_key,user_id,actor_user_id,state) VALUES (?,?,?,?,'committed')",
      [historicalAttempt,photoKey,userId,userId]);
    const historicalPhoto = await requestPhoto();
    assertPhoto(historicalPhoto);
    assert.deepEqual(Buffer.from(await historicalPhoto.arrayBuffer()),photoBytes);

    // Use the actual authenticated backend writer against real MySQL/HTTP.
    const adminName = "photo_ci_" + randomUUID().replaceAll("-", "").slice(0,16);
    const [photoAdmin] = await conn.execute<ResultSetHeader>(
      "INSERT INTO users (openId,username,password_hash,loginMethod,role,operational_role) VALUES (?,?,?,'local_password','admin','administrador')",
      ["local:"+adminName,adminName,passwordHash],
    );
    photoAdminId=photoAdmin.insertId;
    const adminToken=await createLocalSessionToken(photoAdminId,passwordHash);
    const adminIdentity=await verifyLocalSessionToken(adminToken);
    assert.ok(adminIdentity);
    const original=Buffer.concat([photoBytes,Buffer.from("original")]);
    const replacement=Buffer.concat([photoBytes,Buffer.from("replaced")]);
    const expectedDigest=createHash("sha256").update(original).digest("hex");
    const uploaded=await uploadUserProfilePhoto({userId,actorUserId:photoAdminId,fileName:"ci.png",
      contentType:"image/png",dataBase64:original.toString("base64")},
      {session:adminIdentity,expectedActor:{role:"admin",operationalRole:"administrador",teamId:null}});
    const newPhotoKey=uploaded.url.slice("/manus-storage/".length);
    assert.ok(isReservedProfilePhotoKey(newPhotoKey));
    const [newReservation]=await conn.execute<RowDataPacket[]>(
      "SELECT attempt_id,state,content_sha256,byte_size FROM profile_photo_upload_attempts WHERE storage_key=?",
      [newPhotoKey]);
    assert.equal(newReservation[0]?.state,"committed");
    assert.equal(newReservation[0]?.content_sha256,expectedDigest);
    assert.equal(Number(newReservation[0]?.byte_size),original.length);
    const verifiedPhoto=await requestPhoto(newPhotoKey);
    assertPhoto(verifiedPhoto);
    assert.deepEqual(Buffer.from(await verifiedPhoto.arrayBuffer()),original);
    objects.set(newPhotoKey,{bytes:replacement,contentType:"image/png"});
    try {
      const altered=await requestPhoto(newPhotoKey);
      assert.equal(altered.status,502);
      assert.notEqual(altered.headers.get("content-type"),"image/png");
      assert.notDeepEqual(Buffer.from(await altered.arrayBuffer()),replacement);
    } finally {objects.set(newPhotoKey,{bytes:original,contentType:"image/png"});}
    const beforeInvalid=readPresignRequests;
    await conn.execute("UPDATE profile_photo_upload_attempts SET content_sha256=NULL WHERE storage_key=?",[newPhotoKey]);
    try {
      assert.equal((await requestPhoto(newPhotoKey)).status,404);
      assert.equal(readPresignRequests,beforeInvalid,"incomplete integrity metadata must stop before provider I/O");
    } finally {await conn.execute("UPDATE profile_photo_upload_attempts SET content_sha256=? WHERE storage_key=?",[expectedDigest,newPhotoKey]);}
    const beforeChanged=[readPresignRequests,readObjectRequests];
    duringGet=()=>conn.execute("UPDATE profile_photo_upload_attempts SET content_sha256=? WHERE storage_key=?",["f".repeat(64),newPhotoKey]);
    try {
      const changed=await requestPhoto(newPhotoKey);
      assert.equal(changed.status,403);
      assert.notEqual(changed.headers.get("content-type"),"image/png");
      assert.deepEqual([readPresignRequests,readObjectRequests],[beforeChanged[0]+1,beforeChanged[1]+1]);
    } finally {
      duringGet=undefined;
      await conn.execute("UPDATE profile_photo_upload_attempts SET content_sha256=? WHERE storage_key=?",[expectedDigest,newPhotoKey]);
    }
    assertPhoto(await requestPhoto(newPhotoKey));
    // Restore the legacy fixture for the existing session-revocation case.
    await conn.execute("UPDATE user_profiles SET avatar_storage_key=? WHERE user_id=?",[photoKey,userId]);
    console.log("PASS: actual profile upload persists SHA-256 and length; exact new bytes accepted; same-size valid-signature replacement, incomplete metadata and digest changes during provider GET denied; historical no-digest photo remains compatible.");
    await rejectDuringPhoto(()=>revokeAllLocalAuthSessions(userId!),async()=>{},401);
    assert.equal(await isLocalAuthSessionActive(freshIdentity),false);
    const beforeRevokedPhoto=readPresignRequests;
    assert.equal((await requestPhoto()).status,401);
    assert.equal(readPresignRequests,beforeRevokedPhoto);
    console.log("PASS: own-profile photo HTTP GET/HEAD remains inline and private; anonymous, foreign and duplicate owners denied before I/O; current session, active account, exact reference and MIME revalidated after I/O; invalid provider bytes/MIME denied.");

  } finally {
    if (proxyServer) await new Promise<void>(resolve => proxyServer!.close(() => resolve()));
    if (serverStarted) await new Promise<void>(resolve => server.close(() => resolve()));
    if (userId) await conn.execute("DELETE FROM profile_photo_upload_attempts WHERE user_id = ?", [userId]).catch(() => {});
    if (photoAdminId) {
      await conn.execute("DELETE FROM local_auth_sessions WHERE user_id = ?", [photoAdminId]).catch(() => {});
      await conn.execute("DELETE FROM users WHERE id = ?", [photoAdminId]).catch(() => {});
    }
    if (userId) await conn.execute("DELETE FROM incident_evidence_upload_attempts WHERE actor_user_id = ?", [userId]).catch(() => {});
    if (incidentId) await conn.execute("DELETE FROM incidents WHERE id = ?", [incidentId]).catch(() => {});
    if (unrelatedUserId) await conn.execute("DELETE FROM local_auth_sessions WHERE user_id = ?", [unrelatedUserId]).catch(() => {});
    if (unrelatedUserId) await conn.execute("DELETE FROM users WHERE id = ?", [unrelatedUserId]).catch(() => {});
    if (scopedRoleId) await conn.execute("DELETE FROM access_roles WHERE id = ?", [scopedRoleId]).catch(() => {});
    if (unrelatedTeamId) await conn.execute("DELETE FROM teams WHERE id = ?", [unrelatedTeamId]).catch(() => {});
    if (teamId) await conn.execute("DELETE FROM teams WHERE id = ?", [teamId]).catch(() => {});
    if (userId) await conn.execute("DELETE FROM local_auth_sessions WHERE user_id = ?", [userId]).catch(() => {});
    if (userId) await conn.execute("DELETE FROM users WHERE id = ?", [userId]).catch(() => {});
    if (uploadRoleId) await conn.execute("DELETE FROM access_roles WHERE id=?", [uploadRoleId]).catch(() => {});
    if (organizationId) await conn.execute("DELETE FROM organizations WHERE id=?", [organizationId]).catch(() => {});
    if (otherOrganizationId) await conn.execute("DELETE FROM organizations WHERE id=?", [otherOrganizationId]).catch(() => {});
    await conn.end();
    objects.clear();
    signedGetTokens.clear();
  }
}

void main().then(
  () => process.stdout.write("Local storage HTTP + MySQL smoke completed.\n",
    () => process.exit(0)),
  error => {
    // Never print JWT, cookie, DATABASE_URL, private key or object bytes.
    const message = error instanceof Error ? error.message : "unknown";
    process.stderr.write("Local storage CI validation failed: " + message + "\n",
      () => process.exit(1));
  },
);
