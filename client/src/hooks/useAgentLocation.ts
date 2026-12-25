import { trpc } from "@/lib/trpc";
import { useEffect, useRef, useState } from "react";

const REPORT_INTERVAL_MS = 20_000;

export function shouldReportLocation(lastSentAt: number, currentTime: number) {
  return currentTime - lastSentAt >= REPORT_INTERVAL_MS;
}

export function useAgentLocation(teamId: number | null | undefined, enabled: boolean) {
  const [state, setState] = useState<"idle" | "requesting" | "sharing" | "error">("idle");
  const [message, setMessage] = useState<string>("");
  // A request started by a previous watcher cannot be cancelled reliably.
  // Do not start an overlapping request or let its result update a new watcher.
  const inFlight = useRef(false);
  const { mutateAsync, isPending } = trpc.teams.recordLocation.useMutation({ networkMode: "always", retry: false });

  useEffect(() => {
    if (!enabled || !teamId) {
      setState("idle");
      setMessage("");
      return;
    }
    if (!navigator.geolocation) {
      setState("error");
      setMessage("Este dispositivo não disponibiliza geolocalização.");
      return;
    }

    let active = true;
    let lastSentAt = 0;
    let signalVersion = 0;
    setState("requesting");
    setMessage("");
    const watchId = navigator.geolocation.watchPosition(
      position => {
        if (!active || navigator.onLine === false) return;
        const captured = new Date(position.timestamp).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
        const now = Date.now();
        if (inFlight.current || !shouldReportLocation(lastSentAt, now)) return;
        lastSentAt = now;
        inFlight.current = true;
        const sendingVersion = ++signalVersion;
        setMessage(`Posição capturada às ${captured}. Aguardando envio.`);
        void (async () => {
          try {
            await mutateAsync({
              teamId,
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracyMeters: position.coords.accuracy,
              speedMetersPerSecond: position.coords.speed ?? undefined,
              headingDegrees: position.coords.heading ?? undefined,
              capturedAt: new Date(position.timestamp),
            });
            if (active && sendingVersion === signalVersion) {
              setState("sharing");
              setMessage(`Posição de ${captured} enviada. Precisão aproximada: ${Math.round(position.coords.accuracy)} m.`);
            }
          } catch {
            if (active && sendingVersion === signalVersion) {
              setState("error");
              setMessage("Não foi possível enviar a localização. Uma nova captura poderá ser enviada quando houver conexão.");
            }
          } finally {
            inFlight.current = false;
          }
        })();
      },
      error => {
        if (!active) return;
        ++signalVersion;
        setState("error");
        setMessage(error.code === 1 ? "Permissão de localização negada. Verifique as permissões do aparelho." : error.code === 2 ? "GPS sem sinal ou localização desativada. Verifique o aparelho." : "Não foi possível obter a localização a tempo. Tente em local aberto.");
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
    );
    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
    // The mutation result object changes on every render; mutateAsync is stable.
  }, [enabled, mutateAsync, teamId]);

  return { state, message, isSending: isPending };
}
