import { describe, expect, it } from "vitest";
import { normalizeIncidentStageSummary } from "./incidentStageSummary";

describe("valores SQL dos tempos de etapa", () => {
  it.each([
    {total: null, observed: 0, averageMinutes: null},
    {total: "", observed: 0, averageMinutes: null},
    {total: 9, observed: false, averageMinutes: null},
    {total: 9, observed: 1, averageMinutes: " "},
  ])("recusa conversões silenciosas de agregados SQL inválidos: %j", row => {
    expect(() => normalizeIncidentStageSummary(row)).toThrow("Agregado de tempo na etapa inconsistente.");
  });

  it("continua aceitando resultados DECIMAL do driver", () => {
    expect(normalizeIncidentStageSummary({total:"2", observed:"1", averageMinutes:"3.0000"}))
      .toEqual({total:2, observed:1, averageMinutes:3});
  });

  it("preserva a ausência de amostras", () => {
    expect(normalizeIncidentStageSummary({total:2, observed:0, averageMinutes:null}))
      .toEqual({total:2, observed:0, averageMinutes:null});
  });
});
