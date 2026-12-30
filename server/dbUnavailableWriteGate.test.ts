import { afterEach, describe, expect, it } from "vitest";
import {
  assignTeamToIncident,
  createIncident,
  respondToAssignment,
  setDbForTesting,
  transitionIncident,
} from "./dbLegacy";

// R081 (#259): without MySQL, write flows must deny the operation and surface
// the failure instead of reporting success or leaving partial state.
const session = { userId: 1, jti: "b".repeat(64), expiresAt: new Date(Date.now() + 60_000) } as never;
const writes = [
  ["transitionIncident", () => transitionIncident({ incidentId: 1, actorUserId: 1, nextStatus: "aceita", note: "x", session })],
  ["assignTeamToIncident", () => assignTeamToIncident({ incidentId: 1, teamId: 2, actorUserId: 1, session })],
  ["respondToAssignment", () => respondToAssignment({ incidentId: 1, teamId: 2, actorUserId: 1, accepted: true, session })],
  ["createIncident", () => createIncident({
    actorUserId: 1, session, organizationId: 9, category: "outro", priority: "media", origin: "central",
    description: "Sem banco", address: "x", latitude: 0, longitude: 0,
  })],
] as const;

afterEach(() => setDbForTesting(null));

describe("R081 — operação com MySQL indisponível", () => {
  it.each(writes)("%s nega a escrita sem instância de banco", async (_name, run) => {
    setDbForTesting(null);
    await expect(run()).rejects.toThrow(/Banco de dados indisponível/);
  });

  it("propaga a perda de conexão na transação sem confirmar sucesso", async () => {
    let transactions = 0;
    let committed = 0;
    const lost = Object.assign(new Error("Lost connection to MySQL server during query"), { code: "PROTOCOL_CONNECTION_LOST" });
    const failingTx = new Proxy({}, {
      get() {
        return () => { throw lost; };
      },
    });
    const db = {
      async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
        transactions += 1;
        const result = await fn(failingTx);
        committed += 1;
        return result;
      },
    };
    setDbForTesting(db as never);

    for (const [, run] of writes) {
      await expect(run()).rejects.toThrow(/Lost connection/);
    }
    expect(transactions).toBe(writes.length);
    // Nothing reached commit: no caller can observe success or partial state.
    expect(committed).toBe(0);
  });
});
