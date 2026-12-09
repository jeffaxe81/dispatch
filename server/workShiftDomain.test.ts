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
    if (resumed.mode !== "update") throw new Error("Retomada deve atualizar a sessão existente.");
    expect(resumed.sessionPatch).toEqual({ status: "active", pausedAt: null, pausedSeconds: 930 });

    const endAt = new Date("2026-09-04T12:00:00.000Z");
    const ended = resolveWorkShiftTransition({ ...active, pausedSeconds: 930 }, "end", endAt);
    if (ended.mode !== "update") throw new Error("Encerramento deve atualizar a sessão existente.");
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
    if (ended.mode !== "update") throw new Error("Encerramento deve atualizar a sessão existente.");
    expect(ended.sessionPatch.pausedSeconds).toBe(1200);
    expect(ended.sessionPatch.workedSeconds).toBe(13200);
  });

  it("rejeita transições incompatíveis", () => {
    expect(() => resolveWorkShiftTransition(null, "pause", startAt)).toThrow("Inicie a jornada");
    expect(() => resolveWorkShiftTransition(active, "start", startAt)).toThrow("já está em andamento");
    expect(() => resolveWorkShiftTransition(active, "resume", startAt)).toThrow("não está em pausa");
  });
});

describe("integridade das transições de jornada", () => {
  const pausedAt = new Date("2026-09-04T10:00:00.000Z");
  const paused = { ...active, status: "paused" as const, pausedAt };

  it("não transforma uma ação desconhecida em encerramento", () => {
    const action = "finish" as Parameters<typeof resolveWorkShiftTransition>[1];
    expect(() => resolveWorkShiftTransition(active, action, pausedAt)).toThrow("Ação de jornada inválida");
  });

  it("não inicia jornada com horário inválido", () => {
    expect(() => resolveWorkShiftTransition(null, "start", new Date(NaN))).toThrow("Horário da operação inválido");
  });

  it("não grava eventos fora de ordem nem calcula períodos usando datas inválidas", () => {
    const beforeStart = new Date(startAt.getTime() - 1);
    const beforePause = new Date(pausedAt.getTime() - 1);
    expect(() => resolveWorkShiftTransition(active, "pause", beforeStart)).toThrow("Cronologia da jornada inválida");
    expect(() => resolveWorkShiftTransition(paused, "resume", beforePause)).toThrow("Cronologia da jornada inválida");
    expect(() => resolveWorkShiftTransition({ ...active, startedAt: new Date(NaN) }, "end", pausedAt)).toThrow("Cronologia da jornada inválida");
    expect(() => resolveWorkShiftTransition({ ...paused, pausedAt: beforeStart }, "end", pausedAt)).toThrow("Cronologia da jornada inválida");
    expect(resolveWorkShiftTransition(paused, "resume", pausedAt)).toMatchObject({ eventType: "resumed" });
  });

  it("não encerra um registro cujo estado não corresponde aos horários persistidos", () => {
    expect(() => resolveWorkShiftTransition({ ...paused, pausedAt: null }, "end", pausedAt)).toThrow("estado inconsistente");
    expect(() => resolveWorkShiftTransition({ ...active, pausedAt }, "end", pausedAt)).toThrow("estado inconsistente");
    expect(() => resolveWorkShiftTransition({ ...active, endedAt: pausedAt }, "end", pausedAt)).toThrow("estado inconsistente");
  });

  it.each([-1, NaN, Infinity, 1.5])("não usa duração de pausa inválida (%s) para calcular horas trabalhadas", pausedSeconds => {
    expect(() => resolveWorkShiftTransition({ ...active, pausedSeconds }, "end", pausedAt)).toThrow("Tempo acumulado de pausa inválido");
  });
});
