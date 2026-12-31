import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { createWorkflowSlaOperationalReadMySql } from "./workflowSlaOperationalReadMySql";

function fixture() {
  const queries: { sql: string; params: unknown[] }[] = [];
  const client = {
    async query(query: { sql: string }, params: unknown[] = []) {
      queries.push({ sql: query.sql, params });
      if (!/^select/.test(query.sql)) throw new Error(`Unexpected query ${query.sql}`);
      return [[[
        11,
        21,
        9,
        "reminder",
        "pending",
        "open",
        77,
        "2026-10-21 20:15:00",
        "corr-11",
        0,
        Date.parse("2026-10-21T20:30:00.000Z"),
        null,
      ]], []];
    },
  };
  return { db: drizzle({ client: client as never }), queries };
}

describe("D-012J — MySQL SLA operational read store", () => {
  it("consulta somente SLA operacional no tenant e escopo da execução", async () => {
    const f = fixture();
    const rows = await createWorkflowSlaOperationalReadMySql(f.db as never).list({
      organizationId: 9,
      limit: 20,
      now: "2026-10-21T20:00:00.000Z",
    });

    expect(rows).toEqual([expect.objectContaining({
      intentId: 11,
      taskId: 21,
      organizationId: 9,
      eventKind: "reminder",
      deliveryStatus: "pending",
      taskStatus: "open",
      assigneeUserId: 77,
      scheduledAt: "2026-10-21T20:15:00.000Z",
      leaseExpiresAtMs: Date.parse("2026-10-21T20:30:00.000Z"),
      nextAttemptAtMs: null,
    })]);

    const sql = f.queries[0].sql;
    expect(sql).toContain("workflow_sla_event_intents");
    expect(sql).toContain("workflow_tasks");
    expect(sql).toContain("workflow_execution_tenant_scopes");
    expect(sql).toContain("organization_id");
    expect(sql).toContain("workflow_version_id");
    expect(sql).toContain("lease_expires_at_ms");
    expect(sql).toContain("next_attempt_at_ms");
    expect(sql).toContain("node_id");
    expect(f.queries[0].params.filter(value => value === 9)).toHaveLength(2);
    expect(f.queries[0].params).toEqual(expect.arrayContaining([
      "open", "in_progress", "pending", "leased", "dead_letter",
    ]));
  });

  it("rejeita parâmetros inválidos antes de consultar o banco", async () => {
    const f = fixture();
    const store = createWorkflowSlaOperationalReadMySql(f.db as never);
    await expect(store.list({ organizationId: 0, limit: 20, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/parâmetros/i);
    await expect(store.list({ organizationId: 9, limit: 101, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/parâmetros/i);
    expect(f.queries).toHaveLength(0);
  });
});

describe("D-012J J3 — MySQL SLA operational snapshot", () => {
  function snapshotFixture(values: unknown[]) {
    const queries: { sql: string; params: unknown[] }[] = [];
    const client = {
      async query(query: { sql: string }, params: unknown[] = []) {
        queries.push({ sql: query.sql, params });
        if (!/^select/.test(query.sql)) throw new Error(`Unexpected query ${query.sql}`);
        // mysql2 returns rows positionally in the selected column order.
        return [[values], []];
      },
    };
    return { db: drizzle({ client: client as never }), queries };
  }

  it("agrega contadores em SQL sobre todas as linhas do tenant, sem LIMIT", async () => {
    const f = snapshotFixture(["2", "1", "1", "1", "1", "3", "15"]);
    const snapshot = await createWorkflowSlaOperationalReadMySql(f.db as never).snapshot({
      organizationId: 9,
      now: "2026-10-21T20:00:00.000Z",
    });
    expect(snapshot).toEqual({
      pending: 2, leased: 1, deadLetter: 1, expiredLeases: 1,
      waitingRetries: 1, overdue: 3, maxLagMinutes: 15,
    });
    const sql = f.queries[0].sql;
    expect(sql).toContain("SUM(CASE WHEN");
    expect(sql).toContain("lease_expires_at_ms");
    expect(sql).toContain("next_attempt_at_ms");
    expect(sql).toContain("UNIX_TIMESTAMP");
    expect(sql).toContain("GREATEST(0, COALESCE(");
    expect(sql).not.toContain("limit");
    for (const alias of ["as `pending`", "as `leased`", "as `dead_letter`", "as `expired_leases`", "as `waiting_retries`", "as `overdue`", "as `max_lag_minutes`"]) {
      expect(sql).toContain(alias);
    }
    expect(f.queries[0].params.filter(value => value === 9)).toHaveLength(2);
  });

  it("aceita zero explícito retornado pelas agregações e rejeita parâmetros inválidos", async () => {
    const f = snapshotFixture(["0", "0", "0", "0", "0", "0", "0.0000"]);
    const store = createWorkflowSlaOperationalReadMySql(f.db as never);
    expect(await store.snapshot({ organizationId: 9, now: "2026-10-21T20:00:00.000Z" })).toEqual({
      pending: 0, leased: 0, deadLetter: 0, expiredLeases: 0, waitingRetries: 0, overdue: 0, maxLagMinutes: 0,
    });
    await expect(store.snapshot({ organizationId: 0, now: "2026-10-21T20:00:00.000Z" })).rejects.toThrow(/parâmetros/i);
    expect(f.queries).toHaveLength(1);
  });

  it.each([null, undefined, "", "invalid", false, -1, 1.5, "9007199254740992"])(
    "não converte contador inválido (%s) em falso zero",
    async invalid => {
      const f = snapshotFixture([invalid, "0", "0", "0", "0", "0", "0"]);
      await expect(createWorkflowSlaOperationalReadMySql(f.db as never).snapshot({
        organizationId: 9, now: "2026-10-21T20:00:00.000Z",
      })).rejects.toThrow(/Métrica SLA inválida: pending/);
    },
  );

  it("rejeita também atraso negativo inesperado após a agregação SQL", async () => {
    const f = snapshotFixture(["1", "0", "0", "0", "0", "0", "-4"]);
    await expect(createWorkflowSlaOperationalReadMySql(f.db as never).snapshot({
      organizationId: 9, now: "2026-10-21T20:00:00.000Z",
    })).rejects.toThrow(/Métrica SLA inválida: maxLagMinutes/);
  });
});
