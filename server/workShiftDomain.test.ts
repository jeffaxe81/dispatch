import { describe, expect, it } from "vitest";
import { resolveWorkShiftTransition } from "./workShiftDomain";

const startAt = new Date("2026-09-04T08:00:00.000Z");

const active = {
  id: 10,
  startedAt: startAt,
  pausedAt: null,
  endedAt: null,
  status: "active" as const,
  pausedSeconds: 0,
};

describe("work shift domain", () => {
  it("inicia uma nova sessão somente quando não existe sessão aberta", () => {
    expect(resolveWorkShiftTransition(null, "start", startAt)).toMatchObject({
      mode: "create",
      eventType: "started",
      session: {
        status: "active",
        startedAt: startAt,
        pausedSeconds: 0,
        workedSeconds: 0,
      },
    });
  });

  it("pausa, acumula pausas em resume e calcula tempo líquido ao encerrar", () => {
    const pauseAt = new Date("2026-09-04T10:00:00.000Z");
    const paused = resolveWorkShiftTransition(active, "pause", pauseAt);
    expect(paused).toMatchObject({
      mode: "update",
      eventType: "paused",
      sessionPatch: { status: "paused", pausedAt: pauseAt },
      legacyPatch: { shiftPausedAt: pauseAt },
    });

    const resumeAt = new Date("2026-09-04T10:15:30.000Z");
    const resumed = resolveWorkShiftTransition({ ...active, status: "paused", pausedAt: pauseAt }, "resume", resumeAt);
    expect(resumed.sessionPatch).toEqual({ status: "active", pausedAt: null, pausedSeconds: 930 });

    const endAt = new Date("2026-09-04T12:00:00.000Z");
    const ended = resolveWorkShiftTransition({ ...active, pausedSeconds: 930 }, "end", endAt);
    expect(ended.sessionPatch.workedSeconds).toBe(13470);
  });

  it("inclui a pausa corrente quando encerra uma sessão pausada", () => {
    const endAt = new Date("2026-09-04T12:00:00.000Z");
    const ended = resolveWorkShiftTransition({
      ...active,
      status: "paused",
      pausedAt: new Date("2026-09-04T11:45:00.000Z"),
      pausedSeconds: 300,
    }, "end", endAt);
    expect(ended.sessionPatch.pausedSeconds).toBe(1200);
    expect(ended.sessionPatch.workedSeconds).toBe(13200);
  });

  it("rejeita transições incompatíveis", () => {
    expect(() => resolveWorkShiftTransition(null, "pause", startAt)).toThrow("Inicie a jornada");
    expect(() => resolveWorkShiftTransition(active, "start", startAt)).toThrow("já está em andamento");
    expect(() => resolveWorkShiftTransition(active, "resume", startAt)).toThrow("não está em pausa");
  });
  it.each(["pause", "resume", "end"] as const)("rejeita %s sem sessão aberta", action => {
    expect(() => resolveWorkShiftTransition(null, action, startAt)).toThrow("Inicie a jornada");
  });

  it("rejeita ação desconhecida sem encerrar sessão", () => {
    expect(() => resolveWorkShiftTransition(active, "invalid" as never, startAt)).toThrow("Ação de jornada inválida");
  });

  it("rejeita início duplicado e pausa repetida em sessão pausada", () => {
    const paused = { ...active, status: "paused" as const, pausedAt: startAt };
    expect(() => resolveWorkShiftTransition(paused, "start", startAt)).toThrow("já está em andamento");
    expect(() => resolveWorkShiftTransition(paused, "pause", startAt)).toThrow("já está em pausa");
  });
});
