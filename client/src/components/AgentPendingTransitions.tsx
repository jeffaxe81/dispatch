import { t } from "@/lib/i18n/ptBR";
import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { AgentOfflineScope } from "@/lib/agentOffline";
import {
  evaluatePendingTransition,
  isCurrentPendingTransition,
  isValidPendingTransitionConfirmation,
  loadPendingTransitions,
  markPendingTransitionConflict,
  reconcilePendingQueue,
  removePendingTransition,
  type PendingTransition,
  type PendingTransitionConflictReason,
  type PendingTransitionState,
  type ServerIncidentSnapshot,
} from "@/lib/agentPendingTransitions";
import { statusLabels } from "@/lib/operational";

type Props = {
  scope: AgentOfflineScope;
  version: number;
  incidents: ServerIncidentSnapshot[];
  canSend: boolean;
  onSend: (item: PendingTransition) => Promise<ServerIncidentSnapshot | void>;
  onReconcile?: () => Promise<ServerIncidentSnapshot[]>;
  sendTimeoutMs?: number;
};

const STATE_TEXT: Record<PendingTransitionState, string> = {
  ready: "Pronta para envio.",
  applied: "O servidor já avançou para esta situação na revisão seguinte. Confira a cronologia e descarte.",
  conflict: "A ocorrência mudou no servidor. Pendência preservada; revise antes de descartar ou refazer.",
  unavailable: "Ocorrência fora das suas atribuições atuais. Pendência preservada.",
};

const CONFLICT_REASON_TEXT: Record<PendingTransitionConflictReason, string> = {
  invalid_server_revision: "Revisão do servidor ausente ou inválida. Envio bloqueado; pendência preservada.",
  incident_mismatch: "Identificação da ocorrência divergiu no servidor. Envio bloqueado; pendência preservada.",
  redistributed: "Ocorrência redistribuída ou assumida por outro agente/equipe. Envio bloqueado; pendência preservada.",
  ownership_claim_required: "Atendimento devolvido no servidor; reassuma antes de operar. Envio bloqueado; pendência preservada.",
  aba_revision_mismatch: "Revisão divergente no servidor (redistribuição ou ciclo ABA). Envio bloqueado; pendência preservada.",
  revision_mismatch: "Revisão da ocorrência divergiu no servidor. Envio bloqueado; pendência preservada.",
  status_changed: "Situação da ocorrência foi alterada no servidor. Envio bloqueado; pendência preservada.",
  unavailable: "Ocorrência fora das suas atribuições atuais. Envio bloqueado; pendência preservada.",
};

function awaitWithOptionalTimeout<T>(promise: Promise<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const handle = window.setTimeout(() => {
      reject(new Error("Tempo limite excedido aguardando confirmação do servidor."));
    }, timeoutMs);
    promise.then(
      value => { window.clearTimeout(handle); resolve(value); },
      cause => { window.clearTimeout(handle); reject(cause); },
    );
  });
}

export function AgentPendingTransitions({ scope, version, incidents, canSend, onSend, onReconcile, sendTimeoutMs }: Props) {
  const [items, setItems] = useState<PendingTransition[]>([]);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState("");
  const [authoritativeIncidents, setAuthoritativeIncidents] = useState<ServerIncidentSnapshot[]>(incidents);

  const latestIncidentsRef = useRef<ServerIncidentSnapshot[]>(incidents);
  const inFlightRef = useRef<{ kind: "send" | "reconcile"; token: number; pendingId?: string } | null>(null);
  const operationTokenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationTokenRef.current += 1;
      inFlightRef.current = null;
    };
  }, []);

  useEffect(() => {
    latestIncidentsRef.current = incidents;
    setAuthoritativeIncidents(incidents);
    if (canSend && !inFlightRef.current) {
      const reconciled = reconcilePendingQueue(window.sessionStorage, scope, incidents);
      setItems(reconciled.map(entry => entry.item));
    }
  }, [incidents, canSend, scope.userId, scope.organizationId, scope.teamId]);

  const reload = () => {
    if (!mountedRef.current) return;
    setItems(loadPendingTransitions(window.sessionStorage, scope));
  };

  useEffect(() => {
    if (canSend && !inFlightRef.current) {
      const reconciled = reconcilePendingQueue(window.sessionStorage, scope, latestIncidentsRef.current);
      setItems(reconciled.map(entry => entry.item));
    } else {
      reload();
    }
    // Retira da tela o que ultrapassar o prazo de 15 minutos.
    const handle = window.setInterval(reload, 30_000);
    return () => window.clearInterval(handle);
  }, [version, scope.userId, scope.organizationId, scope.teamId]);

  const discard = (item: PendingTransition) => {
    if (inFlightRef.current) return;
    const removed = removePendingTransition(window.sessionStorage, scope, item);
    if (!removed) {
      setError("A pendência expirou ou foi substituída; nenhuma outra pendência foi removida.");
    } else {
      setError("");
    }
    reload();
  };

  const reconcileNow = async () => {
    if (!onReconcile || !canSend || inFlightRef.current) return;
    const token = ++operationTokenRef.current;
    inFlightRef.current = { kind: "reconcile", token };
    setReconciling(true);
    setError("");
    try {
      const fresh = await onReconcile();
      if (!mountedRef.current || operationTokenRef.current !== token) return;
      latestIncidentsRef.current = fresh;
      setAuthoritativeIncidents(fresh);
      const reconciled = reconcilePendingQueue(window.sessionStorage, scope, fresh);
      setItems(reconciled.map(entry => entry.item));
    } catch (cause) {
      if (!mountedRef.current || operationTokenRef.current !== token) return;
      setError(`Falha ao reconciliar pendências: ${cause instanceof Error ? cause.message : "falha de comunicação"}.`);
    } finally {
      if (inFlightRef.current?.token === token) inFlightRef.current = null;
      if (mountedRef.current && operationTokenRef.current === token) setReconciling(false);
    }
  };

  const send = async (item: PendingTransition) => {
    if (!canSend || inFlightRef.current) return;
    const token = ++operationTokenRef.current;
    inFlightRef.current = { kind: "send", token, pendingId: item.id };
    setSendingId(item.id);
    setError("");
    try {
      // Releia a identidade inteira: outra pendência pode ter substituído a exibida.
      if (!isCurrentPendingTransition(window.sessionStorage, scope, item)) {
        setError("A pendência expirou ou foi substituída e não foi enviada.");
        reload();
        return;
      }

      let freshIncidents = latestIncidentsRef.current;
      if (onReconcile) {
        freshIncidents = await onReconcile();
        if (!mountedRef.current || operationTokenRef.current !== token) return;
        latestIncidentsRef.current = freshIncidents;
        setAuthoritativeIncidents(freshIncidents);
        if (!isCurrentPendingTransition(window.sessionStorage, scope, item)) {
          setError("A pendência expirou ou foi substituída durante a reconciliação e não foi enviada.");
          reload();
          return;
        }
      }

      const serverIncident = freshIncidents.find(incident => incident.id === item.incidentId);
      const precheck = evaluatePendingTransition(item, serverIncident, scope);
      if (precheck.state !== "ready") {
        if (precheck.state === "conflict" || precheck.state === "unavailable") {
          markPendingTransitionConflict(window.sessionStorage, scope, item, {
            reason: precheck.reason ?? "unavailable",
            serverStatus: serverIncident?.status,
            serverRevision: serverIncident?.statusRevision,
            serverResponsibleAgentId: serverIncident?.responsibleAgentId,
          });
          setError(CONFLICT_REASON_TEXT[precheck.reason ?? "unavailable"]);
        } else {
          setError("O servidor já aplicou esta transição na revisão seguinte. Envio duplicado evitado.");
        }
        reload();
        return;
      }

      const confirmed = await awaitWithOptionalTimeout(onSend(item), sendTimeoutMs);
      if (!mountedRef.current || operationTokenRef.current !== token) return;
      const confirmedSnapshot = confirmed ?? undefined;

      // Impede que confirmação inválida ou resposta após conflito concorrente remova a pendência incorretamente.
      if (!isValidPendingTransitionConfirmation(item, confirmedSnapshot, scope)) {
        markPendingTransitionConflict(window.sessionStorage, scope, item, {
          reason: "revision_mismatch",
          serverStatus: confirmedSnapshot?.status,
          serverRevision: confirmedSnapshot?.statusRevision,
          serverResponsibleAgentId: confirmedSnapshot?.responsibleAgentId,
        });
        setError("Confirmação do servidor inconsistente com a pendência local. Pendência preservada para conferência.");
        reload();
        return;
      }

      const hasStructuredConfirmation = Boolean(confirmedSnapshot && typeof confirmedSnapshot === "object" && Object.keys(confirmedSnapshot).length > 0);
      if (!hasStructuredConfirmation) {
        const latestServer = latestIncidentsRef.current.find(incident => incident.id === item.incidentId);
        const latestCheck = evaluatePendingTransition(item, latestServer, scope);
        if (latestCheck.state === "conflict" || latestCheck.state === "unavailable") {
          markPendingTransitionConflict(window.sessionStorage, scope, item, {
            reason: latestCheck.reason ?? "unavailable",
            serverStatus: latestServer?.status,
            serverRevision: latestServer?.statusRevision,
            serverResponsibleAgentId: latestServer?.responsibleAgentId,
          });
          setError("A ocorrência entrou em conflito durante o envio. Pendência preservada para conferência.");
          reload();
          return;
        }
      }

      removePendingTransition(window.sessionStorage, scope, item);
      reload();
    } catch (cause) {
      if (operationTokenRef.current === token) {
        // Invalida o token para que eventual resposta tardia do envio com timeout nunca confirme a pendência.
        operationTokenRef.current += 1;
      }
      if (!mountedRef.current) return;
      setError(`Envio não confirmado: ${cause instanceof Error ? cause.message : "falha de comunicação"}. Confira a situação antes de tentar de novo.`);
      reload();
    } finally {
      if (inFlightRef.current?.token === token) inFlightRef.current = null;
      if (mountedRef.current) setSendingId(null);
    }
  };

  if (!items.length && !error) return null;
  const busy = sendingId !== null || reconciling;
  return <Card className="border-amber-300 bg-amber-50/60">
    <CardContent className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">{t("field.pending.title")}</h2>
          <p className="mt-1 text-xs text-slate-600">{t("field.pending.ttl")}</p>
        </div>
        {onReconcile && items.length > 0 && (
          <Button type="button" size="sm" variant="outline" disabled={!canSend || busy} onClick={() => void reconcileNow()}>
            {reconciling ? t("field.pending.reconciling") : t("field.pending.reconcile")}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      {items.map(item => {
        const serverIncident = authoritativeIncidents.find(incident => incident.id === item.incidentId);
        const evaluation = evaluatePendingTransition(item, serverIncident, scope);
        const conflictReason = evaluation.reason ?? item.conflict?.reason;
        const statusMessage = (evaluation.state === "conflict" || evaluation.state === "unavailable") && conflictReason
          ? CONFLICT_REASON_TEXT[conflictReason]
          : STATE_TEXT[evaluation.state];
        return <div key={item.id} data-pending-id={item.id} data-reconcile-state={evaluation.state} data-conflict-reason={conflictReason ?? ""} className="space-y-1 text-xs text-slate-700">
          <p><strong>{item.code}</strong> → {statusLabels[item.nextStatus]}: {item.note}</p>
          {canSend && <p>{statusMessage}</p>}
          {!canSend && item.conflict && <p>{CONFLICT_REASON_TEXT[item.conflict.reason]}</p>}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!canSend || evaluation.state !== "ready" || busy} onClick={() => void send(item)}>{t("field.pending.send")}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => discard(item)}>{t("field.pending.discard")}</Button>
          </div>
        </div>;
      })}
    </CardContent>
  </Card>;
}
