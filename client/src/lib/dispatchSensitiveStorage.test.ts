import fs from "node:fs";
import { DURABLE_EPOCH_KEY, DURABLE_QUEUE_KEY, DurableTransitionQueue } from "./durableTransitionQueue";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clearBrowserDispatchDataOnLogout, clearDispatchDataOnLogout, clearSensitiveDispatchStorage } from "./dispatchSensitiveStorage";

function storage(items: Record<string, string>) {
  const map = new Map(Object.entries(items));
  return {
    get length() { return map.size; },
    key(index: number) { return Array.from(map.keys())[index] ?? null; },
    removeItem(key: string) { map.delete(key); },
    getItem(key: string) { return map.get(key) ?? null; },
    setItem(key: string, value: string) { map.set(key, value); },
    has(key: string) { return map.has(key); },
    entries() { return Array.from(map.keys()); },
  };
}
describe("AXED-F050 — limpeza de dados locais sensíveis", () => {
  it("remove sessão de usuário e organização ativa sem apagar preferências genéricas", () => {
    const s = storage({"axe-dispatch-local-user": "{PII}", "dispatch.activeOrganizationId": "10", "dispatch.theme": "dark"});
    expect(clearSensitiveDispatchStorage(s)).toHaveLength(2);
    expect(s.entries()).toEqual(["dispatch.theme"]);
  });
  it("remove todas as visões Kanban de diferentes usuários e tenants no logout", () => {
    const s = storage({"dispatch.kanban.views.v1.1.10": "{search}", "dispatch.kanban.views.v1.2.11": "{}", "unrelated": "ok"});
    clearSensitiveDispatchStorage(s);
    expect(s.entries()).toEqual(["unrelated"]);
  });
  it("limpa futuras chaves offline sob namespace reservado", () => {
    const s = storage({"dispatch.offline.cache.v1.1.10": "sensitive", "dispatch.offline.drafts.10": "text"});
    clearSensitiveDispatchStorage(s);
    expect(s.length).toBe(0);
  });
  it("limpa tanto sessionStorage quanto localStorage, sem clear global", () => {
    const local = storage({"axe-dispatch-local-user": "user", "foreign.key": "untouched"});
    const session = storage({"dispatch.offline.draft": "secret", "foreign-session": "keep"});
    expect(clearDispatchDataOnLogout(local, session)).toEqual({
      local: ["axe-dispatch-local-user"], session: ["dispatch.offline.draft"],
    });
    expect(local.entries()).toEqual(["foreign.key"]);
    expect(session.entries()).toEqual(["foreign-session"]);
  });
  it("limpa fila F284 e marcador nos dois storages, impedindo reuso da instância antiga", () => {
    const scope = { actorUserId: 9, organizationId: 5, teamId: 7 };
    const local = storage({ "dispatch.theme": "dark" });
    const session = storage({ unrelated: "keep" });
    const a = DurableTransitionQueue.open(local, scope);
    const b = DurableTransitionQueue.open(session, scope);
    const cleared = clearDispatchDataOnLogout(local, session);
    for (const keys of [cleared.local, cleared.session]) {
      expect(keys).toEqual(expect.arrayContaining([DURABLE_QUEUE_KEY, DURABLE_EPOCH_KEY]));
    }
    expect(() => a.revalidate(scope)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    expect(() => b.revalidate(scope)).toThrow(expect.objectContaining({ code: "epoch_revoked" }));
    expect(local.entries()).toEqual(["dispatch.theme"]);
    expect(session.entries()).toEqual(["unrelated"]);
  });
  it("remoção é idempotente e não altera entradas durante a enumeração", () => {
    const s = storage({"dispatch.offline.a": "a", "dispatch.offline.b": "b", "dispatch.offline.c": "c"});
    expect(clearSensitiveDispatchStorage(s)).toHaveLength(3);
    expect(clearSensitiveDispatchStorage(s)).toEqual([]);
  });
  it("hook de logout apaga dados em finally e não serializa auth.me no navegador", () => {
    const hook = fs.readFileSync(path.resolve(import.meta.dirname, "../_core/hooks/useAuth.ts"), "utf8");
    expect(hook).toContain("clearBrowserDispatchDataOnLogout(window)");
    expect(hook).not.toContain("JSON.stringify(meQuery.data)");
    expect(hook).toContain('removeItem("axe-dispatch-local-user")');
  });
});

it("a falha de acesso a um armazenamento não impede a limpeza do outro", () => {
  const session = storage({ "dispatch.offline.draft": "draft", unrelated: "keep" });
  const browser = {
    get localStorage(): Storage { throw new DOMException("Negado", "SecurityError"); },
    sessionStorage: session as unknown as Storage,
  };
  expect(clearBrowserDispatchDataOnLogout(browser)).toEqual({ local: [], session: ["dispatch.offline.draft"] });
  expect(session.entries()).toEqual(["unrelated"]);
});

it("uma falha pontual ao enumerar não impede remover as outras entradas", () => {
  const s = storage({ "dispatch.offline.a": "a", unrelated: "keep", "dispatch.offline.b": "b" });
  const partial = {
    get length() { return s.length; },
    key(index: number) {
      if (index === 1) throw new DOMException("Negado", "SecurityError");
      return s.key(index);
    },
    removeItem: s.removeItem,
  };
  expect(clearSensitiveDispatchStorage(partial)).toEqual(["dispatch.offline.a", "dispatch.offline.b"]);
  expect(s.entries()).toEqual(["unrelated"]);
});
