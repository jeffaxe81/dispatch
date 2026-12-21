// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import IncidentAssetContext from "./IncidentAssetContext";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  detail: vi.fn(),
  link: vi.fn(),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    assetInventory: {
      config: { useQuery: () => ({ data: { webUrl: "" } }) },
      search: { useMutation: () => ({ mutateAsync: mocks.search }) },
      detail: { useMutation: () => ({ mutateAsync: mocks.detail }) },
      linkOccurrence: { useMutation: () => ({ mutateAsync: mocks.link }) },
    },
  },
}));

vi.mock("@/components/LazyLeafletOperationalMap", () => ({
  default: ({ assets, incidents }: { assets: Array<{ id: string }>; incidents: Array<{ code: string }> }) =>
    <div data-testid="inventory-map">{assets[0]?.id}:{incidents[0]?.code}</div>,
}));

describe("IncidentAssetContext occurrence isolation", () => {
  it("closes the map and clears the selected asset when switching occurrences", async () => {
    const asset = { id: "asset-1", code: "PST-001", name: "Poste", assetType: "poste", status: "ativo", latitude: 0, longitude: 0 };
    mocks.search.mockResolvedValue({ items: [asset] });
    mocks.detail.mockResolvedValue(asset);
    const incident = { code: "OCC-42", category: "fixture", priority: "alta", latitude: 0, longitude: 0 };
    const view = render(<IncidentAssetContext incident={incident} />);
    fireEvent.change(screen.getByPlaceholderText(/buscar ativo/i), { target: { value: asset.code } });
    fireEvent.click(screen.getByRole("button", { name: /^buscar$/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Selecionar " + asset.code }));
    const map = await screen.findByRole("button", { name: /ver no mapa/i });
    fireEvent.click(map);
    expect((await screen.findByTestId("inventory-map")).textContent).toBe("asset-1:OCC-42");
    view.rerender(<IncidentAssetContext incident={{ ...incident, code: "OCC-43" }} />);
    expect(screen.queryByTestId("inventory-map")).toBeNull();
    expect(screen.queryByText(asset.code)).toBeNull();
    expect((screen.getByPlaceholderText(/buscar ativo/i) as HTMLInputElement).value).toBe("");
  });
});
