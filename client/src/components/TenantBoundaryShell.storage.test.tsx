// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  organizations: [{ id: 1, code: "a", name: "Empresa A" }, { id: 2, code: "b", name: "Empresa B" }],
  active: null as number | null,
}));
vi.mock("lucide-react", () => ({ Building2: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 77 }, loading: false }) }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    tenant: { selection: { useQuery: () => ({ data: {
      activeOrganizationId: api.active, organizations: api.organizations, requiresSelection: api.active === null,
    } }) } },
    access: {
      bootstrapState: { useQuery: () => ({}) },
      initializeOrganization: { useMutation: () => ({}) },
    },
  },
}));

import { TenantBoundaryShell } from "./TenantBoundaryShell";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.active = null;
});
function denyStorage() {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Blocked by browser", "SecurityError");
  });
}

describe("seleção da empresa com armazenamento indisponível", () => {
  it("mostra o bloqueio sem abrir conteúdo sem empresa selecionada", () => {
    denyStorage();
    render(<TenantBoundaryShell>Painel da operação</TenantBoundaryShell>);
    fireEvent.click(screen.getByRole("button", { name: /Empresa B/ }));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível salvar a empresa ativa");
    expect(screen.queryByText("Painel da operação")).toBeNull();
  });

  it("não derruba a interface quando a empresa já é validada pela API", () => {
    api.active = 1;
    denyStorage();
    render(<TenantBoundaryShell>Painel da operação</TenantBoundaryShell>);
    expect(screen.getByText("Painel da operação")).toBeTruthy();
  });
});
