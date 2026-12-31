import { t, formatPtBR } from "@/lib/i18n/ptBR";
import React from "react";
import { trpc } from "@/lib/trpc";
import { parseWorkspaceWidgetSettings, type WorkspaceWidgetInstance } from "@shared/workspaceLayout";
import { RefreshControls } from "@/components/RefreshControls";
import { useRefreshSettings } from "@/hooks/useRefreshSettings";
import { WorkspaceWidgetFrame } from "../WorkspaceWidgetFrame";

export type SlaAlertRow = {
  intentId: number;
  taskId: number;
  eventKind: "reminder" | "overdue" | "escalation";
  deliveryStatus: "pending" | "leased" | "dead_letter";
  taskStatus: "open" | "in_progress";
  assigneeUserId: number | null;
  scheduledAt: string;
  attempts: number;
  minutesFromNow: number;
  timing: "future" | "due";
};

export type SlaOperationalSeverity = "normal" | "attention" | "critical" | "quarantine";

export type SlaOperationalFilters = {
  eventKinds?: SlaAlertRow["eventKind"][];
  deliveryStatuses?: SlaAlertRow["deliveryStatus"][];
  taskId?: number;
  assigneeUserId?: number;
};

const eventLabels: Record<SlaAlertRow["eventKind"], string> = {
  reminder: "Lembrete",
  overdue: "Vencimento",
  escalation: "Escalonamento",
};

const deliveryLabels: Record<SlaAlertRow["deliveryStatus"], string> = {
  pending: "Pendente",
  leased: "Reservado",
  dead_letter: "Quarentena",
};

const severityLabels: Record<SlaOperationalSeverity, string> = {
  normal: "normal",
  attention: "atenção",
  critical: "crítica",
  quarantine: "quarentena",
};

function timingLabel(row: SlaAlertRow) {
  if (row.minutesFromNow > 0) return `em ${row.minutesFromNow} min`;
  if (row.minutesFromNow < 0) return `${Math.abs(row.minutesFromNow)} min vencido`;
  return "agora";
}

export function slaOperationalSeverity(row: SlaAlertRow): SlaOperationalSeverity {
  if (row.deliveryStatus === "dead_letter") return "quarantine";
  if (row.timing === "due" && (row.eventKind === "overdue" || row.eventKind === "escalation")) {
    return "critical";
  }
  if (row.timing === "due" || row.eventKind === "reminder") return "attention";
  if (row.minutesFromNow <= 15) return "attention";
  return "normal";
}

export function filterSlaOperationalRows(
  rows: SlaAlertRow[],
  filters: SlaOperationalFilters,
): SlaAlertRow[] {
  return rows
    .filter(row => !filters.eventKinds?.length || filters.eventKinds.includes(row.eventKind))
    .filter(row => !filters.deliveryStatuses?.length || filters.deliveryStatuses.includes(row.deliveryStatus))
    .filter(row => filters.taskId === undefined || row.taskId === filters.taskId)
    .filter(row => filters.assigneeUserId === undefined || row.assigneeUserId === filters.assigneeUserId);
}

export type SlaAlertsSettings = SlaOperationalFilters & { limit: number };

/**
 * D-012J #130: consume the same settings contract validated by the shared
 * workspace layout. Invalid persisted settings fall back to safe defaults;
 * the legacy occurrence-age `riskMinutes` is accepted and dropped.
 */
export function normalizeSlaAlertsSettings(raw: unknown): SlaAlertsSettings {
  try {
    return parseWorkspaceWidgetSettings("sla-alerts", raw ?? {}) as SlaAlertsSettings;
  } catch {
    return parseWorkspaceWidgetSettings("sla-alerts", {}) as SlaAlertsSettings;
  }
}

export type SlaSnapshotCounters = {
  pending: number;
  leased: number;
  deadLetter: number;
  expiredLeases: number;
  waitingRetries: number;
  overdue: number;
  maxLagMinutes: number;
};

export function SlaSnapshotSummary({ snapshot }: { snapshot: SlaSnapshotCounters }) {
  const items: Array<[string, number]> = [
    ["Pendentes", snapshot.pending],
    ["Reservados", snapshot.leased],
    ["Quarentena", snapshot.deadLetter],
    ["Leases vencidos", snapshot.expiredLeases],
    ["Retentativas aguardando", snapshot.waitingRetries],
    ["Vencidos", snapshot.overdue],
    ["Maior atraso (min)", snapshot.maxLagMinutes],
  ];
  return (
    <dl data-testid="sla-snapshot" className="mb-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1">
          <dt className="text-slate-500">{label}</dt>
          <dd className="text-sm font-semibold text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SlaAlertsWidgetView({ rows }: { rows: SlaAlertRow[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">{t("sla.alerts.empty")}</p>;
  }

  return (
    <div className="space-y-2">
      {rows.map(row => {
        const severity = slaOperationalSeverity(row);
        return (
          <article
            key={row.intentId}
            aria-label={`Severidade ${severityLabels[severity]}`}
            data-sla-severity={severity}
            className="rounded-xl border border-amber-200 bg-amber-50/60 p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-amber-800">
                  {formatPtBR.slaTask(row.taskId, eventLabels[row.eventKind])}
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-950">
                  {deliveryLabels[row.deliveryStatus]}
                </div>
              </div>
              <span className="rounded-full bg-white px-2 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
                {timingLabel(row)}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              {formatPtBR.slaAttempts(row.assigneeUserId ? formatPtBR.slaAssignee(row.assigneeUserId) : t("sla.alerts.unassigned"), row.attempts)}
            </p>
          </article>
        );
      })}
    </div>
  );
}

export function SlaAlertsWidget({ widget }: { widget: WorkspaceWidgetInstance }) {
  const settings = normalizeSlaAlertsSettings(widget.settings);
  const refresh = useRefreshSettings();
  const query = trpc.workflowSlaOperational.list.useQuery(
    { limit: settings.limit },
    { refetchInterval: refresh.interval || false },
  );
  const snapshot = trpc.workflowSlaOperational.snapshot.useQuery(
    undefined,
    { refetchInterval: refresh.interval || false },
  );

  if (query.isLoading) return <WorkspaceWidgetFrame title={t("sla.alerts.title")} state="loading" />;
  if (query.error) return <WorkspaceWidgetFrame title={t("sla.alerts.title")} state="error" error={query.error} />;

  const rows: SlaAlertRow[] = (query.data ?? []).map(row => ({
    intentId: row.intentId,
    taskId: row.taskId,
    eventKind: row.eventKind,
    deliveryStatus: row.deliveryStatus,
    taskStatus: row.taskStatus,
    assigneeUserId: row.assigneeUserId,
    scheduledAt: row.scheduledAt,
    attempts: row.attempts,
    minutesFromNow: row.minutesFromNow,
    timing: row.timing,
  }));

  const filteredRows = filterSlaOperationalRows(rows, {
    eventKinds: settings.eventKinds,
    deliveryStatuses: settings.deliveryStatuses,
    taskId: settings.taskId,
    assigneeUserId: settings.assigneeUserId,
  });

  return (
    <WorkspaceWidgetFrame title={t("sla.alerts.title")}>
      <div className="mb-3">
        <RefreshControls
          compact
          interval={refresh.interval}
          onIntervalChange={refresh.setInterval}
          onRefresh={() => Promise.all([query.refetch(), snapshot.refetch()])}
          refreshing={query.isFetching || snapshot.isFetching}
        />
      </div>
      {snapshot.error ? (
        <p role="alert" className="mb-3 text-xs text-rose-700">{t("sla.snapshot.error")}</p>
      ) : snapshot.isLoading ? (
        <p role="status" className="mb-3 text-xs text-slate-500">{t("sla.snapshot.loading")}</p>
      ) : snapshot.data ? <SlaSnapshotSummary snapshot={snapshot.data} /> : null}
      <SlaAlertsWidgetView rows={filteredRows} />
    </WorkspaceWidgetFrame>
  );
}
