import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import { TRPCError } from "@trpc/server";
import { durableTransitionInputSchema, executeDurableTransition } from "./incidentTransitionDurableProcedure";
import { transitionIncidentDurableLab } from "./dbLegacy";
import { durableSessionEpoch } from "./incidentDurableSession";

const session = { jti: "a".repeat(64), userId: 9, expiresAt: new Date("2030-01-01") };
const base = {
  sessionEpoch: durableSessionEpoch(session,{actorUserId:9,organizationId:5,teamId:7}),
  commandId: "3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b",
  incidentId: 42,
  nextStatus: "em_atendimento",
  expectedStatus: "aceita",
  expectedStatusRevision: 3,
  expectedAssignedTeamId: 7,
  note: "Chegada ao local confirmada",
};

const caller = {
  user: { id: 9, role: "user", operationalRole: "agente", teamId: 7 },
  req: {} as never,
};


describe("F284 endpoint durável (laboratório)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("exige UUID v4 minúsculo persistente e revisão esperada obrigatória", () => {
    expect(durableTransitionInputSchema.safeParse(base).success).toBe(true);
    expect(durableTransitionInputSchema.safeParse({ ...base, commandId: base.commandId.toUpperCase() }).success).toBe(false);
    expect(durableTransitionInputSchema.safeParse({ ...base, commandId: "not-a-uuid" }).success).toBe(false);
    expect(durableTransitionInputSchema.safeParse({ ...base, commandId: "3f2b8c1e-4d5a-1e6f-8a9b-0c1d2e3f4a5b" }).success).toBe(false);
    const { expectedStatusRevision: _omit, ...withoutRevision } = base;
    expect(durableTransitionInputSchema.safeParse(withoutRevision).success).toBe(false);
  });

  it("recusa status fora do comando autorizado e campos extras (tokens/coordenadas)", () => {
    expect(durableTransitionInputSchema.safeParse({ ...base, nextStatus: "concluida", expectedStatus: "em_atendimento" }).success).toBe(true);
    expect(durableTransitionInputSchema.safeParse({ ...base, nextStatus: "despachada" }).success).toBe(false);
    expect(durableTransitionInputSchema.safeParse({ ...base, token: "abc" }).success).toBe(false);
    expect(durableTransitionInputSchema.safeParse({ ...base, latitude: -23.5 }).success).toBe(false);
  });

  it("falha fechado fora do laboratório isolado (não promovido a produção)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AXE_RUNTIME_ENV", "production");
    vi.stubEnv("AXE_R004_MYSQL_TESTS", "true");
    await expect(transitionIncidentDurableLab({ ...base, nextStatus: "em_atendimento", actorUserId: 9, expectedTenantId: 1, session } as never))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(transitionIncidentDurableLab({ ...base, nextStatus: "em_atendimento", actorUserId: 9, expectedTenantId: 1, session } as never))
      .rejects.toBeInstanceOf(TRPCError);
  });

  it("rejeita empresa operacional ausente antes de tocar o serviço", async () => {
    const lab = vi.fn();
    await expect(executeDurableTransition({ ctx: caller, input: base as never, tenantId: undefined, transitionIncidentDurableLab: lab as never, session }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(lab).not.toHaveBeenCalled();
  });

  it("propaga tenant, ator e sessão derivados do servidor e mapeia applied/replay", async () => {
    const lab = vi.fn().mockResolvedValueOnce({ kind: "applied", ack: { id: 42, status: "em_atendimento", statusRevision: 4, assignedTeamId: 7, responsibleAgentId: 9, replayed: false } })
      .mockResolvedValueOnce({ kind: "replay", ack: { id: 42, status: "em_atendimento", statusRevision: 4, assignedTeamId: 7, responsibleAgentId: 9, replayed: true } });
    const first = await executeDurableTransition({ ctx: caller, input: base as never, tenantId: 5, transitionIncidentDurableLab: lab as never, session });
    expect(first).toMatchObject({ kind: "applied", ack: { id: 42, statusRevision: 4, replayed: false } });
    expect(lab.mock.calls[0][0]).toMatchObject({ actorUserId: 9, expectedTenantId: 5, commandId: base.commandId, expectedAssignedTeamId: 7 });
    const second = await executeDurableTransition({ ctx: caller, input: base as never, tenantId: 5, transitionIncidentDurableLab: lab as never, session });
    expect(second).toMatchObject({ kind: "replay", ack: { replayed: true } });
  });

  it("rejeita epoch de sessão diferente antes de executar uma mutação", async () => {
    const lab=vi.fn();
    await expect(executeDurableTransition({ctx:caller,input:base as never,tenantId:5,
      transitionIncidentDurableLab:lab as never,session:{...session,jti:"b".repeat(64)}}))
      .rejects.toMatchObject({code:"FORBIDDEN"});
    expect(lab).not.toHaveBeenCalled();
  });

  it("converte colisão de UUID com conteúdo divergente em CONFLICT sem vazar detalhes", async () => {
    const lab = vi.fn().mockResolvedValue({ kind: "conflict" });
    await expect(executeDurableTransition({ ctx: caller, input: base as never, tenantId: 5, transitionIncidentDurableLab: lab as never, session }))
      .rejects.toMatchObject({ code: "CONFLICT", message: "Comando já utilizado com outro conteúdo." });
  });

  it("mantém a procedure legada e a rota legada intactas", () => {
    const routers = readFileSync(resolve(__dirname, "routers.ts"), "utf8");
    const tenant = readFileSync(resolve(__dirname, "tenantAwareAppRouter.ts"), "utf8");
    for (const source of [routers, tenant]) {
      expect(source).toContain("transition: operationalProcedure");
      expect(source).toContain("return transitionIncident({ ...input,");
      expect(source).toContain("transitionDurable: operationalProcedure");
      expect(source).toContain("durableQueueScope: operationalProcedure");
      expect(source).toContain(".input(durableTransitionInputSchema)");
      const durableRoute = source.slice(source.indexOf("transitionDurable: operationalProcedure"),
        source.indexOf("assign: operationalProcedure", source.indexOf("transitionDurable: operationalProcedure")));
      expect(durableRoute).not.toContain("assertExpectedIncidentStatusRevision");
      expect(durableRoute).toContain('input.nextStatus === "concluida" ? "occurrences.close" : "occurrences.transition"');
    }
    expect(readFileSync(resolve(__dirname, "incidentTransitionDurableProcedure.ts"), "utf8")).not.toMatch(/purge|delete\(/);
  });
});
