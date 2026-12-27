import {describe,expect,it} from "vitest";
import {compareAgentOfflineAssignments} from "./agentOfflineReconcile";
const assignment=(id:number,status:string,code="OCO-"+id,statusRevision=1)=>({id,code,category:"Vistoria",status,statusRevision});
describe("AXED-F046 — conferência manual de snapshot com servidor",()=>{
  it("identifica status alterado, atribuição removida e atribuição adicionada",()=>{
    const result=compareAgentOfflineAssignments([assignment(1,"despachada"),assignment(2,"aceita")],
      [assignment(1,"em_atendimento"),assignment(3,"despachada")]);
    expect(result).toMatchObject({changed:1,removed:1,added:1,unchanged:0});
    expect(result.differences).toEqual(expect.arrayContaining([
      expect.objectContaining({id:1,kind:"changed",previousStatus:"despachada",currentStatus:"em_atendimento"}),
      expect.objectContaining({id:2,kind:"removed"}),
      expect.objectContaining({id:3,kind:"added"}),
    ]));
  });
  it("sinaliza inalterado sem propor nenhuma mutação",()=>{
    const result=compareAgentOfflineAssignments([assignment(1,"aceita")],[assignment(1,"aceita")]);
    expect(result).toEqual({changed:0,removed:0,added:0,unchanged:1,differences:[]});
  });
  it("falha fechado com identificadores duplicados ou inválidos",()=>{
    expect(()=>compareAgentOfflineAssignments([assignment(1,"aceita"),assignment(1,"pausada")],[])).toThrow(/inconsistente/);
    expect(()=>compareAgentOfflineAssignments([], [assignment(0,"aceita")])).toThrow(/inconsistente/);
    expect(()=>compareAgentOfflineAssignments(new Array(51).fill(assignment(1,"aceita")),[])).toThrow(/Limite/);
  });
  it("diferenças nunca incluem endereço, descrição ou outras propriedades do objeto",()=>{
    const full={...assignment(1,"aceita"),address:"DADO NÃO AUTORIZADO",description:"PRIVADO"};
    const result=compareAgentOfflineAssignments([full],[assignment(1,"pausada")]);
    expect(JSON.stringify(result)).not.toContain("PRIVADO");
    expect(JSON.stringify(result)).not.toContain("DADO NÃO AUTORIZADO");
  });
});


describe("#326 — comparação contra ABA",()=>{
  it("identifica devolução e redistribuição mesmo com código e status idênticos",()=>{
    const previous=assignment(1,"aceita","OCO-1",4);
    const current=assignment(1,"aceita","OCO-1",7);
    const result=compareAgentOfflineAssignments([previous],[current]);
    expect(result).toMatchObject({changed:1,unchanged:0,differences:[{id:1,kind:"changed",reason:"revision",previousRevision:4,currentRevision:7,previousStatus:"aceita",currentStatus:"aceita"}]});
  });
  it("um resumo v1 sem revisão não comprova igualdade",()=>{
    const {statusRevision: _legacy,...previous}=assignment(1,"aceita");
    const result=compareAgentOfflineAssignments([previous],[assignment(1,"aceita")]);
    expect(result).toMatchObject({changed:1,unchanged:0,differences:[{id:1,kind:"changed",reason:"unknown_revision",currentRevision:1}]});
  });
  it.each([undefined,0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])("rejeita revisão atual ausente/inválida: %s",statusRevision=>{
    expect(()=>compareAgentOfflineAssignments([assignment(1,"aceita")],[{...assignment(1,"aceita"),statusRevision}])).toThrow(/inconsistente/);
  });
});
