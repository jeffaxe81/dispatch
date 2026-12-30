import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { assertCurrentIncidentTransition, assertExpectedIncidentStatusRevision, shouldRecordIncidentStart } from "./incidentTransitionConcurrency";

describe("AXED-F020 — primeira barreira contra transição concorrente", () => {
  it("admite uma transição válida quando o estado informado corresponde ao banco", () => {
    expect(() => assertCurrentIncidentTransition("triagem", "aguardando_despacho", "triagem")).not.toThrow();
  });
  it("rejeita evento stale, mesmo que o novo estado pareça válido no cliente", () => {
    expect(() => assertCurrentIncidentTransition("despachada", "aguardando_despacho", "triagem"))
      .toThrow(/Recarregue a fila/);
  });
  it("retorna erro de conflito, não de falha técnica, para cliente desatualizado", () => {
    try {
      assertCurrentIncidentTransition("em_atendimento", "pausada", "aceita");
      throw new Error("guard não disparou");
    } catch (error) {
      expect(error).toBeInstanceOf(TRPCError);
      expect((error as TRPCError).code).toBe("CONFLICT");
    }
  });
  it("não aceita transição proibida no estado efetivo mesmo sem versão do cliente legado", () => {
    expect(() => assertCurrentIncidentTransition("concluida", "triagem")).toThrow(/não permite/);
    expect(() => assertCurrentIncidentTransition("concluida", "concluida", "concluida")).toThrow(/não permite/);
  });
  it("revalida status sob bloqueio do banco antes de gravar evento e auditoria", () => {
    const db = fs.readFileSync(path.resolve(import.meta.dirname, "dbLegacy.ts"), "utf8");
    const fragment = db.slice(db.indexOf("async function lockIncidentTransition("), db.indexOf("export async function assignTeamToIncident("));
    const lock = fragment.indexOf('.for("update")');
    const validate = fragment.indexOf("assertCurrentIncidentTransition(");
    const update = fragment.indexOf("tx.update(incidents)");
    const audit = fragment.indexOf("tx.insert(auditLogs)");
    expect(lock).toBeGreaterThan(-1);
    expect(validate).toBeGreaterThan(lock);
    expect(update).toBeGreaterThan(validate);
    expect(audit).toBeGreaterThan(update);
  });
  it("Kanban e detalhe enviam status esperado e ambas as rotas aceitam contrato retrocompatível", () => {
    const kanban = fs.readFileSync(path.resolve(import.meta.dirname, "../client/src/pages/KanbanPage.tsx"), "utf8");
    const detail = fs.readFileSync(path.resolve(import.meta.dirname, "../client/src/pages/IncidentDetailPage.tsx"), "utf8");
    expect(kanban).toContain("expectedStatus: incident.status");
    expect(detail).toContain("expectedStatus: incident.status");
    for (const name of ["routers.ts", "tenantAwareAppRouter.ts"]) {
      const router = fs.readFileSync(path.resolve(import.meta.dirname, name), "utf8");
      expect(router).toContain("expectedStatus: statusEnum.optional()");
    }
  });
});

describe("AXED-F020 — CAS monotônico contra ABA",()=>{
  it("impede transição baseada na mesma etapa antiga, mas revisão diferente",()=>{
    expect(()=>assertCurrentIncidentTransition("em_atendimento","pausada","em_atendimento")).not.toThrow();
    expect(()=>assertExpectedIncidentStatusRevision(7,5)).toThrow(/Recarregue a fila/);
    expect(()=>assertExpectedIncidentStatusRevision(7,7)).not.toThrow();
  });
  it("rejeita revision inválida; mantém contrato status-only de consumidor legado",()=>{
    expect(()=>assertExpectedIncidentStatusRevision(0)).toThrow(/Revisão/);
    expect(()=>assertExpectedIncidentStatusRevision(7,0)).toThrow(/Recarregue a fila/);
    expect(()=>assertExpectedIncidentStatusRevision(7)).not.toThrow();
  });
  it("incrementa em todas as três rotas de status e valida CAS antes do encerramento",()=>{
    const src=fs.readFileSync(path.resolve(import.meta.dirname,"dbLegacy.ts"),"utf8");
    // F284 moved the transition body into lockIncidentTransition/applyIncidentTransition.
    const a=src.indexOf("async function lockIncidentTransition(");
    const b=src.indexOf("export async function assignTeamToIncident(");
    const c=src.indexOf("export async function respondToAssignment(");
    const d=src.indexOf("export async function ",c+20);
    const chunks=[src.slice(a,b),src.slice(b,c),src.slice(c,d)];
    expect(chunks[0].indexOf("assertExpectedIncidentStatusRevision(")).toBeGreaterThan(chunks[0].indexOf('.for("update")'));
    expect(chunks[0].indexOf("assertExpectedIncidentStatusRevision(")).toBeLessThan(chunks[0].indexOf("assertRequiredIncidentClosureForms("));
    for(const chunk of chunks)expect(chunk).toContain("statusRevision: sql");
    expect(chunks[1]).toContain('.for("update")');
    expect(chunks[2]).toContain('.for("update")');
    for(const fileName of ["routers.ts","tenantAwareAppRouter.ts"]){
      const api=fs.readFileSync(path.resolve(import.meta.dirname,fileName),"utf8");
      expect(api).toContain("expectedStatusRevision: z.number().int().positive().optional()");
    }
    for(const fileName of ["KanbanPage.tsx","IncidentDetailPage.tsx","AgentPage.tsx"]){
      const ui=fs.readFileSync(path.resolve(import.meta.dirname,"../client/src/pages/"+fileName),"utf8");
      expect(ui).toContain("expectedStatusRevision: incident.statusRevision");
    }
  });
});

describe("F04 — estados persistidos inválidos", () => {
  it.each(["desconhecido", "__proto__", "constructor", "toString"])("nega estado %s como conflito operacional", status => {
    expect(() => assertCurrentIncidentTransition(status as never, "triagem")).toThrow(TRPCError);
    try {
      assertCurrentIncidentTransition(status as never, "triagem");
    } catch (error) {
      expect((error as TRPCError).code).toBe("CONFLICT");
    }
  });
});

describe("dispatch response CAS and deterministic redispatch selection", () => {
  it("checks the revision under the incident lock, before reading or writing an assignment", () => {
    const source=fs.readFileSync(path.resolve(import.meta.dirname,"dbLegacy.ts"),"utf8");
    const start=source.indexOf("export async function respondToAssignment(");
    const end=source.indexOf("export function teamLocationAdvancePredicate",start);
    const response=source.slice(start,end);
    const incidentLock=response.indexOf('from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update")');
    const cas=response.indexOf("assertExpectedIncidentStatusRevision(before.statusRevision, input.expectedStatusRevision)");
    const assignmentRead=response.indexOf("from(incidentAssignments)");
    expect(incidentLock).toBeGreaterThan(-1);
    expect(cas).toBeGreaterThan(incidentLock);
    expect(assignmentRead).toBeGreaterThan(cas);
    expect(response.indexOf("tx.update(incidentAssignments)")).toBeGreaterThan(assignmentRead);
    expect(response).toContain("orderBy(desc(incidentAssignments.createdAt), desc(incidentAssignments.id))");
  });
  it("accepts expectedStatusRevision in both API routers and sends it in the web agent", () => {
    for(const name of ["routers.ts","tenantAwareAppRouter.ts"]){
      const src=fs.readFileSync(path.resolve(import.meta.dirname,name),"utf8");
      const response=src.slice(src.indexOf("respondToAssignment: operationalProcedure"),src.indexOf("evidence: router",src.indexOf("respondToAssignment: operationalProcedure")));
      expect(response).toContain("expectedStatusRevision: z.number().int().positive().optional()");
      expect(response).toContain("return respondToAssignment({ ...input");
    }
    const agent=fs.readFileSync(path.resolve(import.meta.dirname,"../client/src/pages/AgentPage.tsx"),"utf8");
    expect(agent).toContain("accepted: true, expectedStatusRevision: incident.statusRevision");
    expect(agent).toContain("accepted: false, expectedStatusRevision: incident.statusRevision");
  });
});

describe("dispatch CAS across competing teams",()=>{
  it("checks tenant, team and revision inside the same transaction before assignment/event/audit inserts",()=>{
    const source=fs.readFileSync(path.resolve(import.meta.dirname,"dbLegacy.ts"),"utf8");
    const start=source.indexOf("export async function assignTeamToIncident(");
    const end=source.indexOf("export async function respondToAssignment(",start);
    const chunk=source.slice(start,end);
    const lock=chunk.indexOf('from(incidents).where(eq(incidents.id, input.incidentId)).limit(1).for("update")');
    const scope=chunk.indexOf("await assertIncidentWriteTenant(");
    const teamLock=chunk.indexOf('from(teams).where(eq(teams.id, input.teamId)).limit(1).for("update")');
    const vehicleLock=chunk.indexOf('from(vehicles).where(eq(vehicles.id,input.vehicleId)).limit(1).for("update")');
    const cas=chunk.indexOf("assertExpectedIncidentStatusRevision(before.statusRevision, input.expectedStatusRevision)");
    expect(lock).toBeGreaterThan(-1);
    expect(scope).toBeGreaterThan(lock);
    expect(teamLock).toBeGreaterThan(scope);
    expect(vehicleLock).toBeGreaterThan(teamLock);
    expect(cas).toBeGreaterThan(vehicleLock);
    expect(chunk.indexOf("tx.insert(incidentAssignments)")).toBeGreaterThan(cas);
    expect(chunk.indexOf("tx.insert(incidentEvents)")).toBeGreaterThan(cas);
    expect(chunk.indexOf("tx.insert(auditLogs)")).toBeGreaterThan(cas);
  });
  it("passes a revision from both routers and the Central dispatch dialog",()=>{
    for(const name of ["routers.ts","tenantAwareAppRouter.ts"]){
      const src=fs.readFileSync(path.resolve(import.meta.dirname,name),"utf8");
      const assign=src.slice(src.indexOf("assign: operationalProcedure"),src.indexOf("respondToAssignment: operationalProcedure"));
      expect(assign).toContain("expectedStatusRevision: z.number().int().positive().optional()");
      expect(assign).toContain("expectedStatusRevision: input.expectedStatusRevision ?? incident.statusRevision");
    }
    const ui=fs.readFileSync(path.resolve(import.meta.dirname,"../client/src/pages/IncidentDetailPage.tsx"),"utf8");
    expect(ui).toContain("assign.mutate({ incidentId, teamId: Number(teamId), expectedStatusRevision: incident.statusRevision })");
  });
});

describe("AXD-TEST-000003 — início do atendimento",()=>{
  it("preserva o primeiro início após duas pausas e a conclusão",()=>{
    const states=["aceita","em_atendimento","pausada","em_atendimento","pausada","em_atendimento","concluida"] as const;
    let startedAt:number|null=null;
    for(let i=1;i<states.length;i++){
      const before=states[i-1]!,next=states[i]!;
      assertCurrentIncidentTransition(before,next,before);
      if(shouldRecordIncidentStart(before,next))startedAt=i;
      expect(startedAt).toBe(1);
    }
  });
  it("não inventa um horário ao retomar registro legado",()=>{
    expect(shouldRecordIncidentStart("pausada","em_atendimento")).toBe(false);
  });
});
