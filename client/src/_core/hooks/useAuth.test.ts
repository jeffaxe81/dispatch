import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "./useAuth";

describe("safeRedirectPath (Semgrep js-open-redirect-from-function, #297 F07)", () => {
  it("aceita apenas caminhos absolutos do mesmo origin", () => {
    expect(safeRedirectPath("/login")).toBe("/login");
    expect(safeRedirectPath("/app/dashboard?x=1")).toBe("/app/dashboard?x=1");
    expect(safeRedirectPath(undefined)).toBe("/login");
  });

  it("rejeita destino externo, protocol-relative, backslash e controle", () => {
    expect(safeRedirectPath("https://evil.example")).toBe("/login");
    expect(safeRedirectPath("//evil.example")).toBe("/login");
    expect(safeRedirectPath("/\\evil.example")).toBe("/login");
    expect(safeRedirectPath("/\tevil")).toBe("/login");
    expect(safeRedirectPath("javascript:alert(1)")).toBe("/login");
    expect(safeRedirectPath(`/${"a".repeat(3000)}`)).toBe("/login");
  });
});
