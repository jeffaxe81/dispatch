import { describe, expect, it } from "vitest";
import { decideGpsIncidentAuthorization } from "./dbLegacy";

describe("GPS — autorização pela ocorrência responsável (#322)", () => {
  const authorized = { incidentId: 41, assignmentId: 77, organizationId: 9, statusRevision: 1 };

  it("aceita exatamente uma ocorrência ativa do agente", () => {
    expect(decideGpsIncidentAuthorization([authorized])).toEqual(authorized);
  });

  it("nega agente sem ocorrência ativa, sem selecionar fallback por equipe", () => {
    expect(() => decideGpsIncidentAuthorization([])).toThrowError(
      "O agente não possui ocorrência ativa sob sua responsabilidade.",
    );
  });

  it("falha fechado quando há mais de uma ocorrência ativa para o mesmo agente", () => {
    expect(() => decideGpsIncidentAuthorization([
      authorized,
      { incidentId: 42, assignmentId: 78, organizationId: 9, statusRevision: 1 },
    ])).toThrowError(/mais de uma ocorrência ativa/);
  });
});
