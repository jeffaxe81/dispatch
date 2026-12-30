import { describe, expect, it } from "vitest";
import { decideGpsIncidentAuthorization, decideLatestGpsAssignment } from "./dbLegacy";

describe("GPS — autorização pela ocorrência responsável (#322/#297)", () => {
  const actor=7, organizationId=9;
  const authorized = { incidentId: 41, organizationId, statusRevision: 1, responsibleAgentId:actor, ownershipClaimRequired:false };
  it("aceita exatamente uma ocorrência ativa da equipe, pertencente ao agente", () => {
    expect(decideGpsIncidentAuthorization([authorized],actor,organizationId)).toEqual(authorized);
  });
  it("nega agente sem ocorrência ativa, sem selecionar fallback por equipe", () => {
    expect(() => decideGpsIncidentAuthorization([],actor,organizationId)).toThrowError(
      "O agente não possui ocorrência ativa sob sua responsabilidade.",
    );
  });
  it("nega ambiguidade mesmo quando outra ocorrência ativa pertence a outro agente", () => {
    expect(() => decideGpsIncidentAuthorization([
      authorized,{...authorized,incidentId:42,responsibleAgentId:8},
    ],actor,organizationId)).toThrowError(/mais de uma ocorrência ativa/i);
  });
  it("nega proprietário diferente, posse revogada e organização ausente/divergente", () => {
    for(const candidate of [
      {...authorized,responsibleAgentId:8},{...authorized,responsibleAgentId:null},
      {...authorized,ownershipClaimRequired:true},{...authorized,organizationId:null},
      {...authorized,organizationId:10},
    ]) expect(()=>decideGpsIncidentAuthorization([candidate],actor,organizationId)).toThrowError(/não possui ocorrência ativa/);
  });
  it("somente autoriza a atribuição mais recente quando ainda aceita",()=>{
    expect(decideLatestGpsAssignment({id:77,status:"aceita"})).toBe(77);
    for(const latest of [undefined,{id:77,status:"cancelada"},{id:77,status:"recusada"},{id:77,status:"pendente"}])
      expect(()=>decideLatestGpsAssignment(latest)).toThrowError(/atribuição aceita/);
  });
});
