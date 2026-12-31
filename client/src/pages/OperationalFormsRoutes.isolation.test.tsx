// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentWithFormsPage, IncidentDetailWithFormsPage } from "./OperationalFormsRoutes";

const context = vi.hoisted(() => ({ routeId: 10, activeId: 10 }));
vi.mock("wouter", () => ({ useRoute: () => [true, { id: String(context.routeId) }] }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { operationalRole: "agente" } }) }));
vi.mock("@/lib/trpc", () => ({
  trpc: { incidents: { list: { useQuery: () => ({ data: { rows: [{ incident: { id: context.activeId, status: "aceita" } }] } }) } } },
}));
vi.mock("./IncidentDetailPage", () => ({ default: () => null }));
vi.mock("./AgentPage", () => ({ default: () => null }));
vi.mock("@/components/forms/IncidentFormsOperationalDock", async () => {
  const React = await import("react");
  return {
    default: function StatefulDock({ incidentId }: { incidentId: number }) {
      const [draft, setDraft] = React.useState("");
      return (
        <div>
          <span data-testid="incident">{incidentId}</span>
          <input aria-label="Rascunho de teste" value={draft} onChange={event => setDraft(event.target.value)} />
        </div>
      );
    },
  };
});

beforeEach(() => { context.routeId = 10; context.activeId = 10; });
afterEach(cleanup);

describe("isolamento do estado local de formulários por ocorrência", () => {
  it.each([
    { name: "detalhe da ocorrência", Page: IncidentDetailWithFormsPage, switchIncident: () => { context.routeId = 11; } },
    { name: "atribuição do agente", Page: AgentWithFormsPage, switchIncident: () => { context.activeId = 11; } },
  ])("preserva rascunho no mesmo ID e reinicia na troca: $name", ({ Page, switchIncident }) => {
    const { rerender } = render(<Page />);
    expect(screen.getByTestId("incident").textContent).toBe("10");
    fireEvent.change(screen.getByLabelText("Rascunho de teste"), { target: { value: "Dados da ocorrência 10" } });
    rerender(<Page />);
    expect((screen.getByLabelText("Rascunho de teste") as HTMLInputElement).value).toBe("Dados da ocorrência 10");
    switchIncident();
    rerender(<Page />);
    expect(screen.getByTestId("incident").textContent).toBe("11");
    expect((screen.getByLabelText("Rascunho de teste") as HTMLInputElement).value).toBe("");
  });
});
