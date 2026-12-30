import { afterEach, describe, expect, it } from "vitest";
import { auditLogs, gpsActorRequestQuotas, incidentAssignments, incidents, organizations, teamLocations, teams, users } from "../drizzle/schema";
import { localAuthSessions, teamLocationSequenceReceipts } from "../drizzle/localAuthSessionsSchema";
import { recordTeamLocation, setDbForTesting } from "./dbLegacy";
import { createHash, randomUUID } from "node:crypto";
import { GPS_MAX_REQUESTS_PER_WINDOW } from "./teamLocationSequence";

// Exercise the actual service and authorization/sequence checks. Only the SQL
// connection is simulated: each committed transaction publishes its snapshot;
// an exception discards the snapshot. MySQL behavior is covered separately by R004.
function fixture(options: { conflict?: boolean; auditFailure?: boolean; unauthorized?: boolean; revokeAfterAdmission?: boolean; redistributeAfterAdmission?: boolean; abaAfterAdmission?: boolean; ambiguous?: boolean; withdrawn?: boolean; unclaimedAssignment?: boolean; count?: number } = {}) {
  const session = { userId: 1, jti: "a".repeat(64), expiresAt: new Date(Date.now() + 60_000) };
  const deviceId = "synthetic-device-01";
  const captureId = randomUUID();
  const input = { userId: 1, teamId: 2, latitude: 0, longitude: 0, capturedAt: new Date(), captureId, sequence: 1, deviceId, session };
  let state = { count: options.count ?? 0, history: 0, receipts: 0, map: 0, audit: 0 };
  let committed = 0;
  const db = {
    async transaction<T>(fn: (tx: unknown) => Promise<T>) {
      const draft = { ...state };
      const tx = {
        select() {
          let table: unknown;
          const chain = {
            from(value: unknown) { table = value; return chain; },
            innerJoin() { return chain; },
            leftJoin() { return chain; },
            where() { return chain; },
            orderBy() { return chain; },
            limit() { return chain; },
            for() {
              if (table === users) return [{ id: 1, active: true, openId: "synthetic", role: "user", operationalRole: "agente", teamId: 2 }];
              if (table === localAuthSessions) return [{ userId: 1, expiresAt: session.expiresAt, revokedAt: options.revokeAfterAdmission && committed > 0 ? new Date() : null }];
              if (table === incidents) {
                if(options.unauthorized)return [];
                const primary={incidentId:3,organizationId:5,statusRevision:options.abaAfterAdmission && committed>0 ? 3 : 1,responsibleAgentId:1,ownershipClaimRequired:false};
                return options.ambiguous?[primary,{...primary,incidentId:7,responsibleAgentId:8}]:[primary];
              }
              if (table === incidentAssignments) return [{
                id: options.redistributeAfterAdmission && committed>0 ? 6 : 4,
                status: options.withdrawn ? "cancelada" : "aceita",
                claimedByUserId: options.unclaimedAssignment ? null : 1,
              }];
              if (table === teams) return [{ id: 2, active: true, organizationId: 5, organizationalUnitId: null }];
              if (table === organizations) return [{ active: true }];
              if (table === gpsActorRequestQuotas) return [{ requestCount: draft.count, expired: 0 }];
              if (table === teamLocationSequenceReceipts) return options.conflict ? [{ sequence: 2, deviceHash: createHash("sha256").update(deviceId, "ascii").digest("hex"), captureId: randomUUID(), payloadHash: "different" }] : [];
              if (table === teamLocations) return [];
              throw Error("Unexpected select");
            },
          };
          return chain;
        },
        insert(table: unknown) {
          return { values() {
            if (table === gpsActorRequestQuotas) return { onDuplicateKeyUpdate: async () => {} };
            if (table === teamLocations) draft.history++;
            else if (table === teamLocationSequenceReceipts) draft.receipts++;
            else if (table === auditLogs) {
              if (options.auditFailure) throw Error("synthetic audit failure");
              draft.audit++;
            } else throw Error("Unexpected insert");
            return Promise.resolve();
          } };
        },
        update(table: unknown) {
          return { set(values: { requestCount?: number }) { return { async where() {
            if (table === gpsActorRequestQuotas) draft.count = values.requestCount!;
            else if (table === teams) draft.map++;
            else throw Error("Unexpected update");
          } }; } };
        },
      };
      const result = await fn(tx);
      state = draft;
      committed++;
      return result;
    },
  };
  setDbForTesting(db as unknown as Parameters<typeof setDbForTesting>[0]);
  return { input, state: () => ({ ...state }) };
}

afterEach(() => setDbForTesting(null));

describe("#266 — quota GPS independente da gravação", () => {
  it("debita conflito de sequência autorizado, sem publicar posição", async () => {
    const f = fixture({ conflict: true });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.state()).toEqual({ count: 1, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("preserva a cobrança após rollback de auditoria, mas não os dados GPS", async () => {
    const f = fixture({ auditFailure: true });
    await expect(recordTeamLocation(f.input)).rejects.toThrow("synthetic audit failure");
    expect(f.state()).toEqual({ count: 1, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("não cobra agente sem posse", async () => {
    const f = fixture({ unauthorized: true });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.state()).toEqual({ count: 0, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("não cobra nem grava quando há dois despachos ativos de agentes diferentes", async () => {
    const f=fixture({ambiguous:true});
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({code:"CONFLICT"});
    expect(f.state()).toEqual({count:0,history:0,receipts:0,map:0,audit:0});
  });

  it("não cobra nem grava quando a atribuição mais recente está cancelada", async () => {
    const f=fixture({withdrawn:true});
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(f.state()).toEqual({count:0,history:0,receipts:0,map:0,audit:0});
  });

  it("não cobra nem grava quando claimedByUserId da atribuição diverge ou está nulo", async () => {
    const f=fixture({unclaimedAssignment:true});
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(f.state()).toEqual({count:0,history:0,receipts:0,map:0,audit:0});
  });

  it("revalida a sessão antes da escrita se revogada após admissão", async () => {
    const f = fixture({ revokeAfterAdmission: true });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.state()).toEqual({ count: 1, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("não associa uma captura à atribuição substituída após a admissão", async () => {
    const f = fixture({ redistributeAfterAdmission: true });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.state()).toEqual({ count: 1, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("rejeita uma captura admitida antes de redistribuição ABA com os mesmos IDs", async () => {
    const f = fixture({ abaAfterAdmission: true });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.state()).toEqual({ count: 1, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("um conflito consome a última admissão e bloqueia outra tentativa", async () => {
    const f = fixture({ conflict: true, count: GPS_MAX_REQUESTS_PER_WINDOW - 1 });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(f.state()).toEqual({ count: GPS_MAX_REQUESTS_PER_WINDOW, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("bloqueia novas requisições quando a quota está saturada", async () => {
    const f = fixture({ count: GPS_MAX_REQUESTS_PER_WINDOW });
    await expect(recordTeamLocation(f.input)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(f.state()).toEqual({ count: GPS_MAX_REQUESTS_PER_WINDOW, history: 0, receipts: 0, map: 0, audit: 0 });
  });

  it("grava a captura válida e cobra exatamente uma admissão", async () => {
    const f = fixture();
    await recordTeamLocation(f.input);
    expect(f.state()).toEqual({ count: 1, history: 1, receipts: 1, map: 1, audit: 1 });
  });
});
