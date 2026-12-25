import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { AgentOfflineScope } from "@/lib/agentOffline";
import { loadPendingTransitions, reconcilePendingTransition, removePendingTransition, type PendingTransition, type PendingTransitionState } from "@/lib/agentPendingTransitions";
import { statusLabels } from "@/lib/operational";

type Props = {
  scope: AgentOfflineScope;
  version: number;
  incidents: { id: number; status: string; statusRevision: number }[];
  canSend: boolean;
  onSend: (item: PendingTransition) => Promise<void>;
};

const STATE_TEXT: Record<PendingTransitionState, string> = {
  ready: "Pronta para envio.",
  applied: "O servidor já está nesta situação. Confira a cronologia e descarte.",
  conflict: "A ocorrência mudou no servidor. Descarte e refaça, se necessário.",
  unavailable: "Ocorrência fora das suas atribuições atuais.",
};

export function AgentPendingTransitions({ scope, version, incidents, canSend, onSend }: Props) {
  const [items, setItems] = useState<PendingTransition[]>([]);
  const [sending, setSending] = useState<number | null>(null);
  const [error, setError] = useState("");
  const reload = () => setItems(loadPendingTransitions(window.sessionStorage, scope));
  useEffect(() => {
    reload();
    // Retira da tela o que ultrapassar o prazo de 15 minutos.
    const handle = window.setInterval(reload, 30_000);
    return () => window.clearInterval(handle);
  }, [version]);

  const discard = (incidentId: number) => {
    removePendingTransition(window.sessionStorage, scope, incidentId);
    reload();
  };
  const send = async (item: PendingTransition) => {
    setSending(item.incidentId);
    setError("");
    try {
      // Releitura: a pendência pode ter expirado desde a última renderização.
      if (!loadPendingTransitions(window.sessionStorage, scope).some(current => current.incidentId === item.incidentId)) {
        setError("A pendência expirou e não foi enviada.");
        reload();
        return;
      }
      await onSend(item);
      discard(item.incidentId);
    } catch (cause) {
      setError(`Envio não confirmado: ${cause instanceof Error ? cause.message : "falha de comunicação"}. Confira a situação antes de tentar de novo.`);
    } finally {
      setSending(null);
    }
  };

  if (!items.length && !error) return null;
  return <Card className="border-amber-300 bg-amber-50/60">
    <CardContent className="space-y-3 p-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Pendências não enviadas</h2>
        <p className="mt-1 text-xs text-slate-600">Ficam só nesta sessão por até 15 minutos.</p>
      </div>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      {items.map(item => {
        const state = reconcilePendingTransition(item, incidents.find(incident => incident.id === item.incidentId));
        return <div key={item.incidentId} className="space-y-1 text-xs text-slate-700">
          <p><strong>{item.code}</strong> → {statusLabels[item.nextStatus]}: {item.note}</p>
          {canSend && <p>{STATE_TEXT[state]}</p>}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!canSend || state !== "ready" || sending !== null} onClick={() => void send(item)}>Enviar pendência</Button>
            <Button type="button" size="sm" variant="outline" disabled={sending !== null} onClick={() => discard(item.incidentId)}>Descartar</Button>
          </div>
        </div>;
      })}
    </CardContent>
  </Card>;
}
