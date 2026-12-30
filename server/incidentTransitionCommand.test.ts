import assert from "node:assert/strict";
import { describe, it } from "vitest";
import * as protocol from "./incidentTransitionCommand";
const { prepareIncidentTransitionCommand, classifyIncidentTransitionReceipt, F284_LAB_POLICY } = protocol;
const command = {
  commandId: "a7d58fb7-c1a2-4abb-9fab-5cd59d0a190d",
  incidentId: 31, expectedStatus: "aceita" as const, expectedStatusRevision: 4,
  expectedAssignedTeamId: 7, nextStatus: "em_atendimento" as const, note: " Observação ",
};
const scope = { actorUserId: 12, organizationId: 3, teamId: 7, sessionHash: "a".repeat(64) };
const prepared = () => prepareIncidentTransitionCommand(command, scope);
const receipt = () => ({
  ...prepared(),
  resultStatus: "em_atendimento", resultStatusRevision: 5, resultResponsibleAgentId: 12,
});

describe("F284 approved laboratory command contract", () => {
  it("retains approved limits without activating expiry or automatic dispatch", () => {
    assert.deepEqual(F284_LAB_POLICY, { receiptWindowMs: 86400000, queueTtlMs: 900000, maxPending: 10, operation: "incidents.transition", manualConfirmation: true, purgeEnabled: false, allowedNextStatuses: ["em_atendimento", "pausada", "concluida"] });
  });
  it("canonicalizes trimmed note but never returns or stores the note", () => {
    const p = prepared();
    assert.deepEqual(p, prepareIncidentTransitionCommand({ ...command, note: "Observação" }, scope));
    assert.match(p.payloadHash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(p).includes("Observação"));
    assert.equal(p.commandId, command.commandId);
  });
  it("rejects caller IDs other than canonical lowercase UUID v4 and invalid revision", () => {
    for (const commandId of ["pt-1", "legacy-1", command.commandId.toUpperCase(), command.commandId.replace("-4abb-", "-1abb-"), command.commandId.replace("-9fab-", "-7fab-")])
      assert.throws(() => prepareIncidentTransitionCommand({ ...command, commandId }, scope));
    for (const expectedStatusRevision of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER])
      assert.throws(() => prepareIncidentTransitionCommand({ ...command, expectedStatusRevision }, scope));
  });
  it("distinguishes absent, null, and different expected team, and all mutation fields", () => {
    for (const change of [{ expectedAssignedTeamId: undefined }, { expectedAssignedTeamId: null }, { expectedAssignedTeamId: 8 }, { expectedStatus: undefined }, { expectedStatus: "pausada" }, { expectedStatusRevision: 5 }, { incidentId: 32 }, { nextStatus: "pausada" }, { note: "Outro texto" }]) {
      assert.notEqual(prepareIncidentTransitionCommand({ ...command, ...change }, scope).payloadHash, prepared().payloadHash);
    }
  });
  it("rejects invalid scope and non-transition operations", () => {
    for (const patch of [{ actorUserId: 0 }, { organizationId: 0 }, { teamId: 0 }, { sessionHash: "raw-token" }])
      assert.throws(() => prepareIncidentTransitionCommand(command, { ...scope, ...patch }));
    assert.throws(() => prepareIncidentTransitionCommand({ ...command, nextStatus: "unknown" }, scope));
  });
  it("returns the stored minimal ACK, not the latest incident state", () => {
    assert.deepEqual(classifyIncidentTransitionReceipt(prepared(), receipt()), {
      kind: "replay", ack: { id: 31, status: "em_atendimento", statusRevision: 5, responsibleAgentId: 12, assignedTeamId: 7, replayed: true },
    });
    assert.deepEqual(classifyIncidentTransitionReceipt(prepared(), null), { kind: "new" });
  });
  it("does not disclose a receipt belonging to another actor, organization, team or session", () => {
    for (const patch of [{ actorUserId: 13 }, { actorUserId: null }, { organizationId: 4 }, { teamId: 8 }, { sessionHash: "b".repeat(64) }, { incidentId: 32 }]) {
      assert.deepEqual(classifyIncidentTransitionReceipt(prepared(), { ...receipt(), ...patch }), { kind: "conflict" });
    }
  });
  it("refuses a changed payload or malformed recorded result", () => {
    for (const patch of [{ payloadHash: "f".repeat(64) }, { resultStatusRevision: 6 }, { resultStatus: "pausada" }, { resultResponsibleAgentId: 0 }, { commandId: "b7d58fb7-c1a2-4abb-9fab-5cd59d0a190d" }])
      assert.deepEqual(classifyIncidentTransitionReceipt(prepared(), { ...receipt(), ...patch }), { kind: "conflict" });
  });
});

describe("F284 transaction orchestration (synthetic store, not MySQL proof)", () => {
  const duplicate = new Error("command collision");
  const denied = new Error("authorization denied");
  const ack = { id: 31, status: "em_atendimento", statusRevision: 5, responsibleAgentId: 12, assignedTeamId: 7, replayed: false as const };
  function storeFixture(mode: "new" | "replay" | "collision" | "denied-recovery" | "error" | "missing-winner" | "bad-ack") {
    let transactions = 0, committedWrites = 0, rolledBackWrites = 0;
    const events: string[] = [];
    const store: Parameters<typeof protocol.runDurableIncidentTransition>[0] = {
      isCommandCollision: error => error === duplicate,
      async transaction(work) {
        const attempt = ++transactions;
        let writes = 0;
        try {
          const value = await work({
            async authorizeAndLock() {
              events.push("authorize:" + attempt);
              if (mode === "denied-recovery" && attempt === 2) throw denied;
              return prepared();
            },
            async findReceipt() {
              events.push("lookup:" + attempt);
              return mode === "replay" || (attempt === 2 && mode !== "missing-winner") ? receipt() : null;
            },
            async apply() {
              events.push("apply:" + attempt); writes += 3; // transition/event/audit
              return mode === "bad-ack" ? { ...ack, statusRevision: 6 } : ack;
            },
            async insertReceipt() {
              events.push("insert:" + attempt);
              if (["collision","denied-recovery","missing-winner"].includes(mode)) throw duplicate;
              if (mode === "error") throw new Error("disk error");
              writes++;
            },
          });
          committedWrites += writes;
          events.push("commit:" + attempt);
          return value;
        } catch (error) {
          rolledBackWrites += writes;
          events.push("rollback:" + attempt);
          throw error;
        }
      },
    };
    return {store, events, counts: () => ({transactions,committedWrites,rolledBackWrites})};
  }
  it("commits the event, audit, transition and receipt atomically", async () => {
    const f = storeFixture("new");
    assert.deepEqual(await protocol.runDurableIncidentTransition(f.store), { kind: "applied", ack });
    assert.deepEqual(f.events, ["authorize:1","lookup:1","apply:1","insert:1","commit:1"]);
    assert.deepEqual(f.counts(),{transactions:1,committedWrites:4,rolledBackWrites:0});
  });
  it("replays without mutation only after current authorization", async () => {
    const f = storeFixture("replay");
    assert.equal((await protocol.runDurableIncidentTransition(f.store)).kind,"replay");
    assert.deepEqual(f.events,["authorize:1","lookup:1","commit:1"]);
    assert.equal(f.counts().committedWrites,0);
  });
  it("rolls back the losing mutation before a newly authorized replay", async () => {
    const f = storeFixture("collision");
    assert.equal((await protocol.runDurableIncidentTransition(f.store)).kind,"replay");
    assert.deepEqual(f.events,["authorize:1","lookup:1","apply:1","insert:1","rollback:1","authorize:2","lookup:2","commit:2"]);
    assert.deepEqual(f.counts(),{transactions:2,committedWrites:0,rolledBackWrites:3});
  });
  it("denies recovery after authorization loss, without inspecting the winner", async () => {
    const f = storeFixture("denied-recovery");
    await assert.rejects(protocol.runDurableIncidentTransition(f.store), denied);
    assert.ok(!f.events.includes("lookup:2"));
    assert.equal(f.counts().committedWrites,0);
  });
  it("does not retry unrelated database errors or invent ACKs", async () => {
    for (const mode of ["error","bad-ack"] as const) {
      const f = storeFixture(mode);
      await assert.rejects(protocol.runDurableIncidentTransition(f.store));
      assert.deepEqual(f.counts(),{transactions:1,committedWrites:0,rolledBackWrites:3});
    }
    const f = storeFixture("missing-winner");
    assert.deepEqual(await protocol.runDurableIncidentTransition(f.store),{kind:"conflict"});
    assert.equal(f.counts().committedWrites,0);
  });
});
