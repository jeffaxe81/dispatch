import { describe, expect, it, vi } from "vitest";
import { createFormsApi } from "./forms/formsRouter";
import { nestedRecordFromProcedures } from "./tenantAwareAppRouter";
import { runCli } from "./recovery/cli";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Regressions for the security-category Semgrep signals triaged under #297 F07.
describe("Semgrep F07 — prototype-pollution-loop (tenantAwareAppRouter)", () => {
  it("monta roteadores aninhados sem protótipo herdado", () => {
    const nested = nestedRecordFromProcedures({ "a.b": 1, "a.c": 2, single: 3 });
    expect(nested).toEqual({ a: { b: 1, c: 2 }, single: 3 });
    expect((nested.a as object).constructor).toBeUndefined();
  });

  it("recusa caminhos que alcançariam Object.prototype", () => {
    for (const path of ["__proto__.polluted", "a.__proto__.x", "constructor.prototype.y", "a.prototype.z"]) {
      expect(() => nestedRecordFromProcedures({ [path]: 1 })).toThrow(/inválido/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("recusa colisão de prefixo sem alterar o objeto do procedimento", () => {
    const original = { marker: true };
    expect(() => nestedRecordFromProcedures({ a: original, "a.b": 2 })).toThrow(/inválido/);
    expect(original).toEqual({ marker: true });
  });

  it("não substitui um namespace já montado por procedimento", () => {
    expect(() => nestedRecordFromProcedures({ "a.b": 2, a: 1 })).toThrow(/inválido/);
  });

  it.each(["", "a..b", ".a", "a."])("recusa segmento vazio no caminho %s", path => {
    expect(() => nestedRecordFromProcedures({ [path]: 1 })).toThrow(/inválido/);
  });
});

describe("Semgrep F07 — unsafe-dynamic-method (formsRouter)", () => {
  it("não resolve métodos herdados do service", async () => {
    const ctx = {
      tenantId: 7,
      userId: 42,
      hasPermission: vi.fn(async () => true),
      assertIncidentScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
      service: {},
    } as any;
    await expect(createFormsApi(ctx).list({})).rejects.toThrow(/indisponível/);
    await expect(createFormsApi(ctx).list({ method: "constructor" })).rejects.toThrow(/indisponível/);
  });

  it("injeta tenant/ator do servidor e descarta tenant do cliente", async () => {
    const list = vi.fn(async (input: Record<string, unknown>) => input);
    const ctx = {
      tenantId: 7,
      userId: 42,
      hasPermission: vi.fn(async () => true),
      assertIncidentScope: vi.fn(),
      assertSubmissionScope: vi.fn(),
      service: { list },
    } as any;
    await createFormsApi(ctx).list({ tenantId: 999, filter: "x" });
    expect(list).toHaveBeenCalledWith({ filter: "x", tenantId: 7, actorUserId: 42 });
  });
});

describe("Semgrep F07 — unsafe-dynamic-method (recovery CLI)", () => {
  it("despacha restore/verify por mapa explícito", async () => {
    const calls: string[] = [];
    const result = { runId: "r1", stage: "restore", outcome: "completed" } as any;
    const operations = {
      backup: vi.fn(async () => result),
      restore: vi.fn(async () => { calls.push("restore"); return result; }),
      verify: vi.fn(async () => { calls.push("verify"); return result; }),
    } as any;
    const pkg = await realpath(await mkdtemp(join(tmpdir(), "dispatch-hardening-")));
    try {
      await runCli(["restore", "--package", pkg], {}, operations);
      await runCli(["verify", "--package", pkg], {}, operations);
    } finally {
      await rm(pkg, { recursive: true, force: true });
    }
    expect(calls).toEqual(["restore", "verify"]);
    // argv text can never select an inherited operation.
    expect((await runCli(["constructor"], {}, operations)).code).toBe(2);
  });
});
