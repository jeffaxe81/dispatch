// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_ORGANIZATION_STORAGE_KEY, SIDEBAR_WIDTH_KEY, readActiveOrganizationPreference,
  persistActiveOrganizationPreference, readDashboardSidebarWidth, writeBrowserPreference,
} from "./browserPreferences";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("preferências operacionais do navegador", () => {
  it.each(["", "0", "-1", "002", " 2 ", "1e1", "9007199254740992"])(
    "ignora valor antigo inválido antes de montar o cabeçalho: %j",
    value => {
      window.localStorage.setItem(ACTIVE_ORGANIZATION_STORAGE_KEY, value);
      expect(readActiveOrganizationPreference()).toBeNull();
    },
  );

  it("preserva identificador canônico sem substituir por um inválido", () => {
    expect(persistActiveOrganizationPreference(42)).toBe(true);
    expect(persistActiveOrganizationPreference(NaN)).toBe(false);
    expect(readActiveOrganizationPreference()).toBe("42");
  });

  it("não quebra a aplicação quando o navegador bloqueia o armazenamento", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Blocked by browser", "SecurityError");
    });
    expect(readActiveOrganizationPreference()).toBeNull();
    expect(persistActiveOrganizationPreference(42)).toBe(false);
    expect(readDashboardSidebarWidth()).toBe(280);
    expect(writeBrowserPreference(SIDEBAR_WIDTH_KEY, "400")).toBe(false);
  });

  it.each(["280px", "NaN", "199", "481", "2000"])("usa largura padrão para %s", value => {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, value);
    expect(readDashboardSidebarWidth()).toBe(280);
  });

  it.each([200, 420, 480])("mantém largura válida %i", value => {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(value));
    expect(readDashboardSidebarWidth()).toBe(value);
  });
});
