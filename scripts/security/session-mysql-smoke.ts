/**
 * Isolated MySQL 8.4 integration smoke. This deliberately writes to a test DB.
 * Guard rails prevent accidental execution against any real client database.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import mysql, { type Connection, type RowDataPacket, type ResultSetHeader } from "mysql2/promise";
import { COOKIE_NAME } from "../../shared/const";
import {
  authenticateLocalRequest,
  createLocalSessionToken,
  hashLocalPassword,
  loginWithLocalCredentials,
  revokeLocalSessionFromRequest,
  verifyLocalSessionToken,
} from "../../server/localAuth";
import {
  hashLocalSessionId,
  isLocalAuthSessionActive,
  revokeAllLocalAuthSessions,
} from "../../server/localAuthSessions";
import { assignTeamToIncident, assignUserRole, createAccessRole, respondToAssignment, setUserLocalCredentials, transitionIncident, updateAccessRole } from "../../server/db";

function guardedTestDatabaseUrl(): string {
  const url = process.env.DATABASE_URL ?? "";
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Test DATABASE_URL is invalid."); }
  if (process.env.SESSION_AUTH_MYSQL_SMOKE !== "1" ||
      process.env.NODE_ENV !== "test" ||
      parsed.protocol !== "mysql:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
      parsed.pathname !== "/dispatch_auth_ci") {
    throw new Error("Refusing session integration smoke outside isolated local CI database.");
  }
  if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET, "utf8") < 32)
    throw new Error("CI needs a random JWT_SECRET (>=32 bytes).");
  return url;
}

async function main(): Promise<void> {
  const url = guardedTestDatabaseUrl();
  // Independent connection simulates a second node observing the shared registry.
  let independent = await mysql.createConnection(url);
  let stoppedServiceId: string | undefined;
  let userId: number | null = null;
  let unrelatedUserId: number | null = null;
  let catalogAdminId: number | null = null;
  let incidentId: number | null = null;
  let teamId: number | null = null;
  let lockConnection: Connection | undefined;
  let sessionTableTemporarilyRenamed = false;
  let auditTableTemporarilyRenamed = false;
  let interrupted: Connection | undefined;
  try {
    const [dbNameRows] = await independent.query<RowDataPacket[]>("SELECT DATABASE() AS db_name");
    assert.equal(dbNameRows[0]?.db_name, "dispatch_auth_ci");
    const username = "auth_smoke_" + randomUUID().slice(0, 12);
    const password = "ci-password-" + randomUUID();
    const initialHash = await hashLocalPassword(password);
    const [insert] = await independent.execute<ResultSetHeader>(
      "INSERT INTO users (openId, username, password_hash, loginMethod) VALUES (?, ?, ?, ?)",
      ["local:" + username, username, initialHash, "local_password"],
    );
    userId = insert.insertId;
    assert.ok(userId > 0);

    const user = await loginWithLocalCredentials({ username, password });
    assert.equal(user.id, userId);
    const token = await createLocalSessionToken(user.id, user.passwordHash!);
    const identity = await verifyLocalSessionToken(token);
    assert.ok(identity);
    const request = { headers: { cookie: COOKIE_NAME + "=" + token } } as Request;
    assert.equal((await authenticateLocalRequest(request))?.id, userId);

    const [records] = await independent.execute<RowDataPacket[]>(
      "SELECT session_hash, user_id, revoked_at FROM local_auth_sessions WHERE user_id = ?",
      [userId],
    );
    assert.equal(records.length, 1);
    assert.equal(records[0].session_hash, hashLocalSessionId(identity.jti));
    assert.equal(records[0].user_id, userId);
    assert.equal(records[0].revoked_at, null);
    assert.equal(records[0].session_hash.includes(token), false);

    // Revocation must be visible through a fresh physical MySQL connection.
    await revokeLocalSessionFromRequest(request);
    assert.equal(await isLocalAuthSessionActive(identity), false);
    assert.equal(await authenticateLocalRequest(request), null);
    await revokeLocalSessionFromRequest(request); // Idempotent.
    const [revoked] = await independent.execute<RowDataPacket[]>(
      "SELECT revoked_at FROM local_auth_sessions WHERE session_hash = ?",
      [hashLocalSessionId(identity.jti)],
    );
    assert.ok(revoked[0]?.revoked_at);

    // A password change revokes all sessions in the SAME transaction.
    const token2 = await createLocalSessionToken(userId, initialHash);
    const token3 = await createLocalSessionToken(userId, initialHash);

    // Critical operational mutation smoke: the transaction must still own a
    // live, non-revoked session at the exact write boundary.
    const teamCode = "CI" + randomUUID().replaceAll("-", "").slice(0, 20);
    const [teamInsert] = await independent.execute<ResultSetHeader>(
      "INSERT INTO teams (code, name, agency) VALUES (?, ?, ?)",
      [teamCode, "Isolated dispatch auth team", "CI"],
    );
    teamId = teamInsert.insertId;
    const incidentCode = "CI" + randomUUID().replaceAll("-", "").slice(0, 20);
    const [incidentInsert] = await independent.execute<ResultSetHeader>(
      "INSERT INTO incidents (code, incident_status, incident_priority, category, incident_origin, description, address, latitude, longitude, created_by_user_id) VALUES (?, 'triagem', 'media', ?, 'central', ?, ?, ?, ?, ?)",
      [incidentCode, "Homologation", "Isolated session write boundary scenario", "CI isolated address", "-27.0", "-48.0", userId],
    );
    incidentId = incidentInsert.insertId;
    const liveOperationalSession = await verifyLocalSessionToken(token2);
    assert.ok(liveOperationalSession);
    const queued = await transitionIncident({
      incidentId, actorUserId: userId, nextStatus: "aguardando_despacho",
      note: "Isolated session validation before transition",
      session: liveOperationalSession,
    });
    assert.equal(queued.status, "aguardando_despacho");
    const dispatched = await assignTeamToIncident({
      incidentId, teamId, actorUserId: userId, session: liveOperationalSession,
    });
    assert.equal(dispatched.status, "despachada");
    // This fixture now enters the same live actor/team boundary as the field router.
    await independent.execute("UPDATE users SET operational_role='agente', teamId=? WHERE id=?", [teamId,userId]);
    const accepted = await respondToAssignment({
      incidentId, teamId, actorUserId: userId, accepted: true,
      note: "Operational session guard confirmed", session: liveOperationalSession,
    });
    assert.equal(accepted.status, "aceita");

    // A concurrent logout wins the session-row lock: the operation must wait
    // and abort after revocation, leaving status unchanged.
    const conflictingSession = await verifyLocalSessionToken(token3);
    assert.ok(conflictingSession);
    await independent.beginTransaction();
    await independent.execute(
      "UPDATE local_auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE session_hash = ?",
      [hashLocalSessionId(conflictingSession.jti)],
    );
    const pendingTransition = transitionIncident({
      incidentId, actorUserId: userId, nextStatus: "em_atendimento",
      note: "This transition must fail after the concurrent logout",
      session: conflictingSession,
    });
    // Attach a rejection handler immediately while another transaction owns the lock.
    const pendingOutcome = pendingTransition.then(
      () => "accepted" as const, () => "rejected" as const,
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    await independent.commit();
    assert.equal(await pendingOutcome, "rejected");
    const [stillAccepted] = await independent.execute<RowDataPacket[]>(
      "SELECT incident_status AS status FROM incidents WHERE id = ?", [incidentId],
    );
    assert.equal(stillAccepted[0]?.status, "aceita");

    const newPassword = "ci-replacement-" + randomUUID();
    const newHash = await hashLocalPassword(newPassword);
    await setUserLocalCredentials({
      userId, username, passwordHash: newHash, actorUserId: userId,
    });
    assert.equal(await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + token2 },
    } as Request), null);
    assert.equal(await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + token3 },
    } as Request), null);
    await assert.rejects(loginWithLocalCredentials({ username, password }));
    const reauthenticated = await loginWithLocalCredentials({ username, password: newPassword });
    assert.equal(reauthenticated.id, userId);

    // Create the role through a distinct authenticated synthetic administrator.
    // The field user's assignment/revocation behavior remains unchanged.
    const adminUsername = "auth_catalog_" + randomUUID().slice(0, 12);
    const [catalogAdmin] = await independent.execute<ResultSetHeader>(
      "INSERT INTO users (openId, username, password_hash, loginMethod, role, operational_role) VALUES (?, ?, ?, ?, 'admin', 'administrador')",
      ["local:" + adminUsername, adminUsername, newHash, "local_password"],
    );
    catalogAdminId = catalogAdmin.insertId;
    const catalogToken = await createLocalSessionToken(catalogAdminId, newHash);
    const catalogSession = await verifyLocalSessionToken(catalogToken);
    assert.ok(catalogSession);
    // Assigning a new profile must invalidate ALL prior sessions atomically.
    const role = await createAccessRole({
      code: "session_ci_" + randomUUID().slice(0, 12),
      name: "Ephemeral auth test role",
      defaultScope: "global",
      permissionIds: [],
      actorUserId: catalogAdminId,
      expectedActor: { role: "admin", operationalRole: "administrador", teamId: null },
      session: catalogSession,
    });
    const beforeAssign = await createLocalSessionToken(userId, newHash);
    const assigned = await assignUserRole({
      userId,
      roleId: role.id,
      actorUserId: userId,
    });
    assert.ok(assigned.id > 0);
    assert.equal(await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + beforeAssign },
    } as Request), null, "old session must be revoked after profile replacement");

    // A role's shared policy affects each current assignee.
    // Description-only edits must NOT log the user out.
    const beforeDisplayChange = await createLocalSessionToken(userId, newHash);
    await updateAccessRole({
      roleId: role.id,
      name: "Renamed ephemeral auth test role",
      actorUserId: userId,
    });
    assert.equal((await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + beforeDisplayChange },
    } as Request))?.id, userId, "presentation-only role change must preserve the session");

    // A shared role change must never revoke an unrelated user's session.
    const unrelatedUsername = "auth_other_" + randomUUID().slice(0, 12);
    const [unrelatedInsert] = await independent.execute<ResultSetHeader>(
      "INSERT INTO users (openId, username, password_hash, loginMethod) VALUES (?, ?, ?, ?)",
      ["local:" + unrelatedUsername, unrelatedUsername, newHash, "local_password"],
    );
    unrelatedUserId = unrelatedInsert.insertId;
    const unrelatedToken = await createLocalSessionToken(unrelatedUserId, newHash);
    assert.equal((await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + unrelatedToken },
    } as Request))?.id, unrelatedUserId);

    // Changing scope/active/permission matrix MUST revoke current sessions.
    await updateAccessRole({
      roleId: role.id,
      defaultScope: "organizacao",
      actorUserId: userId,
    });
    assert.equal(await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + beforeDisplayChange },
    } as Request), null, "security-sensitive role update must revoke assigned sessions");
    assert.equal((await authenticateLocalRequest({
      headers: { cookie: COOKIE_NAME + "=" + unrelatedToken },
    } as Request))?.id, unrelatedUserId, "other users must not be revoked by unrelated role updates");

    // Deterministic race: while an administrator locks the user row and
    // rotates credentials, another node tries to register an OLD snapshot.
    lockConnection = await mysql.createConnection(url);
    await lockConnection.beginTransaction();
    await lockConnection.execute("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    const pending = createLocalSessionToken(userId, newHash);
    // Avoid unhandled rejection while transaction A holds the lock.
    const pendingResult = pending.then(() => "accepted" as const, () => "rejected" as const);
    await new Promise(resolve => setTimeout(resolve, 150));
    await lockConnection.execute(
      "UPDATE users SET password_hash = ? WHERE id = ?",
      [await hashLocalPassword("ci-racing-" + randomUUID()), userId],
    );
    await lockConnection.commit();
    assert.equal(await pendingResult, "rejected");
    await lockConnection.end();
    lockConnection = undefined;

    // Fail closed if the session registry disappears; never accept a JWT by
    // cryptographic signature alone when the shared store is unavailable.
    const [latest] = await independent.execute<RowDataPacket[]>(
      "SELECT password_hash FROM users WHERE id = ?", [userId],
    );
    const newest = await createLocalSessionToken(userId, String(latest[0]?.password_hash));
    const newestReq = { headers: { cookie: COOKIE_NAME + "=" + newest } } as Request;
    assert.equal((await authenticateLocalRequest(newestReq))?.id, userId);
    const newestIdentity=await verifyLocalSessionToken(newest);
    assert.ok(newestIdentity);
    const [beforeDown]=await independent.execute<RowDataPacket[]>(
      "SELECT incident_status AS status,status_revision AS revision FROM incidents WHERE id=?",[incidentId],
    );
    assert.equal(beforeDown[0]?.status,"aceita");
    const revision=Number(beforeDown[0]?.revision);
    assert.ok(Number.isSafeInteger(revision)&&revision>0);
    const nextTransition={incidentId,actorUserId:userId,expectedStatus:"aceita" as const,
      expectedStatusRevision:revision,nextStatus:"em_atendimento" as const,
      note:"Synthetic recovery after registry outage",session:newestIdentity};
    await independent.query("RENAME TABLE local_auth_sessions TO local_auth_sessions_smoke_unavailable");
    sessionTableTemporarilyRenamed = true;
    await assert.rejects(authenticateLocalRequest(newestReq));
    await assert.rejects(transitionIncident(nextTransition));
    const [duringDown]=await independent.execute<RowDataPacket[]>(
      "SELECT incident_status AS status,status_revision AS revision FROM incidents WHERE id=?",[incidentId],
    );
    assert.deepEqual(duringDown,beforeDown);
    await independent.query("RENAME TABLE local_auth_sessions_smoke_unavailable TO local_auth_sessions");
    sessionTableTemporarilyRenamed = false;
    assert.equal((await authenticateLocalRequest(newestReq))?.id,userId);
    // Lose the audit table AFTER the status update and event insert in the
    // real transition function. Its entire transaction must roll back.
    await independent.query("RENAME TABLE audit_logs TO audit_logs_smoke_unavailable");
    auditTableTemporarilyRenamed = true;
    await assert.rejects(transitionIncident(nextTransition));
    const [afterAuditFailure]=await independent.execute<RowDataPacket[]>(
      "SELECT incident_status AS status,status_revision AS revision FROM incidents WHERE id=?",[incidentId],
    );
    assert.deepEqual(afterAuditFailure,beforeDown);
    const [rolledBackEvents]=await independent.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM incident_events WHERE incident_id=? AND event_type='status_changed' AND next_status='em_atendimento'",[incidentId],
    );
    assert.equal(Number(rolledBackEvents[0]?.total),0);
    await independent.query("RENAME TABLE audit_logs_smoke_unavailable TO audit_logs");
    auditTableTemporarilyRenamed = false;

    // Real transport failure: kill ONLY a dedicated synthetic connection
    // created by this guarded smoke after it has written in a transaction.
    interrupted = await mysql.createConnection(url);
    const [connectionInfo] = await interrupted.query<RowDataPacket[]>("SELECT DATABASE() AS db_name, CONNECTION_ID() AS connection_id");
    assert.equal(connectionInfo[0]?.db_name,"dispatch_auth_ci");
    const connectionId=Number(connectionInfo[0]?.connection_id);
    assert.ok(Number.isSafeInteger(connectionId)&&connectionId>0);
    await interrupted.beginTransaction();
    await interrupted.execute("UPDATE incidents SET incident_status='em_atendimento', status_revision=status_revision+1 WHERE id=?",[incidentId]);
    await interrupted.execute("INSERT INTO incident_events (incident_id, actor_user_id, event_type, previous_status, next_status, message) VALUES (?,?,'status_changed','aceita','em_atendimento','Uncommitted synthetic transaction')",[incidentId,userId]);
    await independent.query("KILL CONNECTION "+connectionId);
    await assert.rejects(Promise.resolve().then(()=>interrupted!.commit()));
    interrupted.destroy();
    interrupted=undefined;
    // A locking read waits for MySQL to release the interrupted transaction.
    await independent.beginTransaction();
    const [afterDisconnect]=await independent.execute<RowDataPacket[]>(
      "SELECT incident_status AS status,status_revision AS revision FROM incidents WHERE id=? FOR UPDATE",[incidentId],
    );
    assert.deepEqual(afterDisconnect,beforeDown);
    await independent.commit();
    const [interruptedEvents]=await independent.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM incident_events WHERE incident_id=? AND event_type='status_changed' AND next_status='em_atendimento'",[incidentId],
    );
    assert.equal(Number(interruptedEvents[0]?.total),0);
    console.log("PASS: audit unavailable rolls back real mutation; killed MySQL transaction rolls back status and history.");

    // The Actions job supplies ONLY its own ephemeral mysql service ID.
    // Never infer a container from a name or accept a remote DB.
    const serviceId=process.env.AXE_CI_MYSQL_SERVICE_ID;
    if(serviceId !== undefined){
      assert.equal(process.env.CI,"true");
      assert.equal(process.env.GITHUB_ACTIONS,"true");
      assert.match(serviceId,/^[a-f0-9]{64}$/);
      const parsed=new URL(url);
      assert.equal(parsed.hostname,"127.0.0.1");
      assert.equal(parsed.port,"3306");
      const inspect=JSON.parse(execFileSync("docker",["inspect",serviceId],{encoding:"utf8",timeout:15_000}))[0];
      assert.equal(inspect.Id,serviceId);
      assert.equal(inspect.Config.Image,"mysql:8.4");
      assert.ok(inspect.Config.Env.includes("MYSQL_DATABASE=dispatch_auth_ci"));
      assert.ok(inspect.NetworkSettings.Ports["3306/tcp"].some((p:{HostPort:string})=>p.HostPort==="3306"));
      assert.equal(inspect.State.Running,true);

      interrupted=await mysql.createConnection(url);
      await interrupted.beginTransaction();
      await interrupted.execute("UPDATE incidents SET incident_status='em_atendimento',status_revision=status_revision+1 WHERE id=?",[incidentId]);
      await interrupted.execute("INSERT INTO incident_events (incident_id,actor_user_id,event_type,previous_status,next_status,message) VALUES (?,?,'status_changed','aceita','em_atendimento','Uncommitted before service restart')",[incidentId,userId]);
      // Stop the full CI service with an open transaction. Mark it before
      // stopping so finally can restore it even when the command fails.
      stoppedServiceId=serviceId;
      execFileSync("docker",["stop","--time","10",serviceId],{timeout:30_000,stdio:"ignore"});
      interrupted.destroy();interrupted=undefined;
      independent.destroy();
      await assert.rejects(async()=>{
        const unexpectedlyConnected=await mysql.createConnection(url);
        await unexpectedlyConnected.end();
      });
      await assert.rejects(authenticateLocalRequest(newestReq));
      await assert.rejects(transitionIncident(nextTransition));
      execFileSync("docker",["start",serviceId],{timeout:30_000,stdio:"ignore"});
      stoppedServiceId=undefined;
      let restarted:Connection|undefined;
      for(let attempt=0;attempt<45;attempt++){
        try{
          const connection=await mysql.createConnection(url);
          try{await connection.query("SELECT 1");restarted=connection;break;}
          catch{connection.destroy();}
        }catch{}
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      assert.ok(restarted,"disposable MySQL service must recover");
      independent=restarted;
      const [afterRestart]=await independent.execute<RowDataPacket[]>(
        "SELECT incident_status AS status,status_revision AS revision FROM incidents WHERE id=?",[incidentId]);
      assert.deepEqual(afterRestart,beforeDown);
      const [eventsAfterRestart]=await independent.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM incident_events WHERE incident_id=? AND event_type='status_changed' AND next_status='em_atendimento'",[incidentId]);
      assert.equal(Number(eventsAfterRestart[0]?.total),0);
      // Reuse the original application pool, not a newly injected DB handle.
      assert.equal((await authenticateLocalRequest(newestReq))?.id,userId);
      console.log("PASS: full disposable MySQL service stopped, denied auth/write, restarted; uncommitted mutation rolled back and application pool recovered.");
    } else if(process.env.GITHUB_ACTIONS==="true") {
      throw new Error("Missing isolated MySQL service ID in CI.");
    }

    const recovered=await transitionIncident(nextTransition);
    assert.equal(recovered.status,"em_atendimento");
    assert.equal(recovered.statusRevision,revision+1);
    await assert.rejects(transitionIncident(nextTransition));
    const [recoveryEvents]=await independent.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM incident_events WHERE incident_id=? AND event_type='status_changed' AND next_status='em_atendimento'",[incidentId],
    );
    assert.equal(Number(recoveryEvents[0]?.total),1);
    const [recoveryAudit]=await independent.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM audit_logs WHERE resource_type='incident' AND resource_id=? AND action='status_transition' AND JSON_UNQUOTE(JSON_EXTRACT(after_data,'$.status'))='em_atendimento'",[incidentId],
    );
    assert.equal(Number(recoveryAudit[0]?.total),1);
    console.log("PASS: registry unavailable, writes rejected, recovery and explicit CAS transition exactly once.");

    // Bulk logout and registration must serialize on the same user row.
    // Simulate a second instance registering while holding the user lock.
    lockConnection = await mysql.createConnection(url);
    await lockConnection.beginTransaction();
    await lockConnection.execute("SELECT id FROM users WHERE id=? FOR UPDATE", [userId]);
    let bulkSettled=false;
    const bulkOutcome=revokeAllLocalAuthSessions(userId).then(
      ()=>{bulkSettled=true;return "revoked" as const;},
      ()=>{bulkSettled=true;return "failed" as const;},
    );
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.equal(bulkSettled,false,"bulk revocation must wait for the registration user lock");
    const pendingIdentity={userId,jti:randomUUID().replaceAll("-","")+randomUUID().replaceAll("-",""),
      expiresAt:new Date(Math.floor((Date.now()+600_000)/1000)*1000)};
    await lockConnection.execute(
      "INSERT INTO local_auth_sessions (session_hash,user_id,expires_at) VALUES (?,?,?)",
      [hashLocalSessionId(pendingIdentity.jti),userId,pendingIdentity.expiresAt],
    );
    await lockConnection.commit();
    await lockConnection.end();
    lockConnection=undefined;
    assert.equal(await bulkOutcome,"revoked");
    const [bulkRows]=await independent.execute<RowDataPacket[]>(
      "SELECT revoked_at FROM local_auth_sessions WHERE session_hash=?",
      [hashLocalSessionId(pendingIdentity.jti)],
    );
    assert.ok(bulkRows[0]?.revoked_at,"session committed before bulk revocation must be revoked");
    assert.equal(await isLocalAuthSessionActive(pendingIdentity),false);
    assert.equal(await authenticateLocalRequest(newestReq), null);
    assert.equal((await authenticateLocalRequest({
      headers:{cookie:COOKIE_NAME+"="+unrelatedToken},
    } as Request))?.id,unrelatedUserId,"another user's session must survive bulk logout");
    await revokeAllLocalAuthSessions(userId); // Idempotent.
    console.log("PASS: bulk logout serialized against registration and isolated unrelated account.");
    console.log("PASS: MySQL 8.4 sessions, dispatch transitions/assignment/acceptance, concurrent revocation, replay, RBAC changes, reset, fail-closed.");
  } finally {
    if(stoppedServiceId) {
      try { execFileSync("docker",["start",stoppedServiceId],{timeout:30_000,stdio:"ignore"}); } catch {}
    }
    if (lockConnection) {
      await lockConnection.rollback().catch(() => {});
      await lockConnection.end().catch(() => {});
    }
    if (interrupted) interrupted.destroy();
    await independent.rollback().catch(() => {});
    if (auditTableTemporarilyRenamed)
      await independent.query("RENAME TABLE audit_logs_smoke_unavailable TO audit_logs").catch(() => {});
    if (sessionTableTemporarilyRenamed)
      await independent.query("RENAME TABLE local_auth_sessions_smoke_unavailable TO local_auth_sessions").catch(() => {});
    if (incidentId !== null)
      await independent.execute("DELETE FROM incidents WHERE id = ?", [incidentId]).catch(() => {});
    if (teamId !== null)
      await independent.execute("DELETE FROM teams WHERE id = ?", [teamId]).catch(() => {});
    if (catalogAdminId !== null)
      await independent.execute("DELETE FROM users WHERE id = ?", [catalogAdminId]).catch(() => {});
    if (unrelatedUserId !== null)
      await independent.execute("DELETE FROM users WHERE id = ?", [unrelatedUserId]).catch(() => {});
    if (userId !== null)
      await independent.execute("DELETE FROM users WHERE id = ?", [userId]).catch(() => {});
    await independent.end().catch(() => {});
  }
}

// Drizzle's production-style pool intentionally keeps idle connections open;
// this one-shot CI smoke exits only AFTER all assertions and cleanup completed.
void main().then(
  () => { process.stdout.write("Session MySQL smoke finished.\\n", () => process.exit(0)); },
  error => {
    const message = error instanceof Error ? error.stack ?? error.message : "unknown";
    process.stderr.write("Isolated session registry MySQL validation failed: " + message + "\\n", () => process.exit(1));
  },
);
