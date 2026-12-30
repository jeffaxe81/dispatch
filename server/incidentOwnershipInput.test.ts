import { describe, expect, it } from "vitest";
import { assertOwnershipRole, decideIncidentOwnership, incidentOwnershipInput } from "./incidentOwnershipInput";
import { assertIncidentAgentOwnership } from "./authorization";

const base={incidentId:12,expectedStatusRevision:5,reason:"Troca de plantão"};
describe("posse explícita",()=>{
  it("não aceita identidade fornecida pelo agente ou revisão ausente",()=>{
    expect(incidentOwnershipInput.safeParse({...base,action:"claim",targetAgentId:7}).success).toBe(false);
    expect(incidentOwnershipInput.safeParse({incidentId:12,reason:"Teste",action:"release"}).success).toBe(false);
  });
  it("apenas o titular devolve e exige nova tomada",()=>{
    const operation=incidentOwnershipInput.parse({...base,action:"release"});
    expect(()=>decideIncidentOwnership(operation,8,{status:"pausada",responsibleAgentId:7})).toThrow(/Somente o responsável/);
    expect(decideIncidentOwnership(operation,7,{status:"pausada",responsibleAgentId:7})).toMatchObject({responsibleAgentId:null,ownershipClaimRequired:true});
    expect(()=>assertIncidentAgentOwnership({id:7,teamId:2,active:true,operationalRole:"agente"},{responsibleAgentId:null,ownershipClaimRequired:true})).toThrow(/Assuma/);
  });
  it("só assume atendimento disponível e não terminal",()=>{
    const operation=incidentOwnershipInput.parse({...base,action:"claim"});
    expect(decideIncidentOwnership(operation,8,{status:"pausada",responsibleAgentId:null})).toMatchObject({responsibleAgentId:8,ownershipClaimRequired:false});
    expect(()=>decideIncidentOwnership(operation,8,{status:"pausada",responsibleAgentId:7})).toThrow(/já possui/);
    expect(()=>decideIncidentOwnership(operation,8,{status:"concluida",responsibleAgentId:null})).toThrow(/situação atual/);
  });
  it("somente supervisão ou administração redistribui",()=>{
    expect(()=>assertOwnershipRole("agente","redistribute")).toThrow(/Perfil/);
    expect(()=>assertOwnershipRole("despachador","redistribute")).toThrow(/Perfil/);
    expect(()=>assertOwnershipRole("supervisor","redistribute")).not.toThrow();
    expect(()=>assertOwnershipRole("administrador","redistribute")).not.toThrow();
  });
});
