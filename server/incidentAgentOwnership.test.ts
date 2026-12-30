import { describe, it, expect } from "vitest";
import { assertIncidentAgentOwnership } from "./authorization";

const agent = { id: 7, operationalRole: "agente" as const, teamId: 3, active: true };
describe("posse individual de atendimento", () => {
  it("aceita o responsável autenticado", () => {
    expect(() => assertIncidentAgentOwnership(agent, { responsibleAgentId: 7 })).not.toThrow();
  });
  it("nega outro agente mesmo quando pertence à mesma equipe", () => {
    expect(() => assertIncidentAgentOwnership(agent, { responsibleAgentId: 8 })).toThrow(/Outro agente/);
  });
  it("preserva registros históricos sem responsável", () => {
    expect(() => assertIncidentAgentOwnership(agent, { responsibleAgentId: null })).not.toThrow();
  });
  it("mantém a atuação do supervisor sujeita às permissões já existentes", () => {
    expect(() => assertIncidentAgentOwnership({ ...agent, operationalRole: "supervisor" }, { responsibleAgentId: 8 })).not.toThrow();
  });
});
