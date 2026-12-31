import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../dbLegacy";
import { workflowSlaEventIntents } from "./workflowSlaEventIntentSchema";
import type { WorkflowSlaOperationalReadStore } from "./workflowSlaOperationalReadModel";
import { workflowExecutionTenantScopes } from "./workflowTenantScopeSchema";
import { workflowTasks } from "./workflowTaskSchema";

type WorkflowDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function validInput(input: { organizationId: number; limit: number; now: string }) {
  return Number.isSafeInteger(input.organizationId) &&
    input.organizationId > 0 &&
    Number.isSafeInteger(input.limit) &&
    input.limit > 0 &&
    input.limit <= 100 &&
    typeof input.now === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.now) &&
    Number.isFinite(Date.parse(input.now)) &&
    new Date(Date.parse(input.now)).toISOString() === input.now;
}

export function createWorkflowSlaOperationalReadMySql(
  db: WorkflowDb,
): WorkflowSlaOperationalReadStore {
  return {
    async list(input) {
      if (!validInput(input)) throw new Error("Parâmetros inválidos para consulta operacional SLA.");

      const rows = await db
        .select({
          intentId: workflowSlaEventIntents.id,
          taskId: workflowSlaEventIntents.taskId,
          organizationId: workflowSlaEventIntents.organizationId,
          eventKind: workflowSlaEventIntents.eventKind,
          deliveryStatus: workflowSlaEventIntents.status,
          taskStatus: workflowTasks.status,
          assigneeUserId: workflowTasks.assigneeUserId,
          scheduledAt: workflowSlaEventIntents.scheduledAt,
          correlationId: workflowSlaEventIntents.correlationId,
          attempts: workflowSlaEventIntents.deliveryAttempts,
          leaseExpiresAtMs: workflowSlaEventIntents.leaseExpiresAtMs,
          nextAttemptAtMs: workflowSlaEventIntents.nextAttemptAtMs,
        })
        .from(workflowSlaEventIntents)
        .innerJoin(workflowTasks, eq(workflowTasks.id, workflowSlaEventIntents.taskId))
        .innerJoin(
          workflowExecutionTenantScopes,
          eq(workflowExecutionTenantScopes.executionId, workflowTasks.executionId),
        )
        .where(and(
          eq(workflowSlaEventIntents.organizationId, input.organizationId),
          eq(workflowExecutionTenantScopes.organizationId, input.organizationId),
          inArray(workflowTasks.status, ["open", "in_progress"]),
          eq(workflowTasks.workflowVersionId, workflowSlaEventIntents.workflowVersionId),
          eq(workflowTasks.nodeId, workflowSlaEventIntents.nodeId),
          inArray(workflowSlaEventIntents.status, ["pending", "leased", "dead_letter"]),
        ))
        .orderBy(
          asc(workflowSlaEventIntents.scheduledAt),
          asc(workflowSlaEventIntents.id),
        )
        .limit(input.limit);

      return rows.map(row => ({
        intentId: row.intentId,
        taskId: row.taskId,
        organizationId: row.organizationId,
        eventKind: row.eventKind,
        deliveryStatus: row.deliveryStatus as "pending" | "leased" | "dead_letter",
        taskStatus: row.taskStatus as "open" | "in_progress",
        assigneeUserId: row.assigneeUserId,
        scheduledAt: row.scheduledAt.toISOString(),
        correlationId: row.correlationId,
        attempts: row.attempts,
        leaseExpiresAtMs: row.leaseExpiresAtMs ?? null,
        nextAttemptAtMs: row.nextAttemptAtMs ?? null,
      }));
    },

    /**
     * Tenant-wide counters for the operational SLA/DLQ snapshot. Aggregated in
     * SQL over every matching row, so the numbers never depend on the list
     * page size. Read-only; the same tenant/scope predicate as `list`.
     */
    async snapshot(input) {
      if (!validInput({ ...input, limit: 1 })) throw new Error("Parâmetros inválidos para snapshot SLA.");
      const nowMs = Date.parse(input.now);
      // Raw SQL projections must carry an explicit alias so mysql2 returns the
      // column under the name drizzle maps it to.
      const count = (name: string, condition: ReturnType<typeof sql>) =>
        sql<number>`COALESCE(SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END), 0)`.as(name);
      const [row] = await db
        .select({
          pending: count("pending", sql`${workflowSlaEventIntents.status} = 'pending'`),
          leased: count("leased", sql`${workflowSlaEventIntents.status} = 'leased'`),
          deadLetter: count("dead_letter", sql`${workflowSlaEventIntents.status} = 'dead_letter'`),
          expiredLeases: count("expired_leases", sql`${workflowSlaEventIntents.status} = 'leased' AND ${workflowSlaEventIntents.leaseExpiresAtMs} IS NOT NULL AND ${workflowSlaEventIntents.leaseExpiresAtMs} <= ${nowMs}`),
          waitingRetries: count("waiting_retries", sql`${workflowSlaEventIntents.status} = 'pending' AND ${workflowSlaEventIntents.nextAttemptAtMs} IS NOT NULL AND ${workflowSlaEventIntents.nextAttemptAtMs} > ${nowMs}`),
          overdue: count("overdue", sql`${workflowSlaEventIntents.status} IN ('pending', 'leased', 'dead_letter') AND UNIX_TIMESTAMP(${workflowSlaEventIntents.scheduledAt}) * 1000 <= ${nowMs}`),
          maxLagMinutes: sql<number>`GREATEST(0, COALESCE(FLOOR((${nowMs} - MIN(UNIX_TIMESTAMP(${workflowSlaEventIntents.scheduledAt})) * 1000) / 60000), 0))`.as("max_lag_minutes"),
        })
        .from(workflowSlaEventIntents)
        .innerJoin(workflowTasks, eq(workflowTasks.id, workflowSlaEventIntents.taskId))
        .innerJoin(
          workflowExecutionTenantScopes,
          eq(workflowExecutionTenantScopes.executionId, workflowTasks.executionId),
        )
        .where(and(
          eq(workflowSlaEventIntents.organizationId, input.organizationId),
          eq(workflowExecutionTenantScopes.organizationId, input.organizationId),
          inArray(workflowTasks.status, ["open", "in_progress"]),
          eq(workflowTasks.workflowVersionId, workflowSlaEventIntents.workflowVersionId),
          eq(workflowTasks.nodeId, workflowSlaEventIntents.nodeId),
          inArray(workflowSlaEventIntents.status, ["pending", "leased", "dead_letter"]),
        ));
      // SQL produces explicit zero for empty sets. Unexpected or missing
      // values must fail closed, not appear as zero operational alerts.
      const toNumber = (value: unknown, field: string) => {
        const parsed = typeof value === "number" ? value :
          typeof value === "string" && /^\d+(?:\.0+)?$/.test(value) ? Number(value) : NaN;
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new Error(`Métrica SLA inválida: ${field}.`);
        }
        return parsed;
      };
      return {
        pending: toNumber(row?.pending, "pending"),
        leased: toNumber(row?.leased, "leased"),
        deadLetter: toNumber(row?.deadLetter, "deadLetter"),
        expiredLeases: toNumber(row?.expiredLeases, "expiredLeases"),
        waitingRetries: toNumber(row?.waitingRetries, "waitingRetries"),
        overdue: toNumber(row?.overdue, "overdue"),
        maxLagMinutes: toNumber(row?.maxLagMinutes, "maxLagMinutes"),
      };
    },
  };
}
