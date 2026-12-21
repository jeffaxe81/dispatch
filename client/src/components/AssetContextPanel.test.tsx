// @vitest-environment jsdom

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AssetContextPanel from "./AssetContextPanel";

const asset = {
  id: "asset-1",
  code: "PST-001",
  name: "Poste 001",
  assetType: "poste",
  status: "ativo",
  latitude: -27.59,
  longitude: -48.55,
};

const other = { ...asset, id: "asset-2", code: "PST-002", name: "Poste 002" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function search(query: string) {
  fireEvent.change(screen.getByPlaceholderText(/buscar ativo/i), { target: { value: query } });
  fireEvent.click(screen.getByRole("button", { name: /^buscar$/i }));
}

async function select(code: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Selecionar " + code }));
}

describe("M14 AssetContextPanel", () => {
  it("pesquisa, seleciona e contextualiza um ativo sem interromper o fluxo da ocorrência", async () => {
    const searchAssets = vi.fn().mockResolvedValue([asset]);
    const linkAsset = vi.fn().mockResolvedValue(undefined);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} linkAsset={linkAsset} inventoryUrl="https://inventory.local" />);

    fireEvent.change(screen.getByPlaceholderText(/buscar ativo/i), { target: { value: "PST-001" } });
    fireEvent.click(screen.getByRole("button", { name: /^buscar$/i }));
    const selectAsset = await screen.findByRole("button", { name: /selecionar PST-001/i });
    fireEvent.click(selectAsset);

    expect(screen.getByText("PST-001")).toBeTruthy();
    expect(screen.getByText("poste · ativo")).toBeTruthy();
    expect(screen.getByRole("link", { name: /abrir prontuário/i }).getAttribute("href")).toBe("https://inventory.local/assets/asset-1");
    expect((screen.getByRole("button", { name: /ver no mapa/i }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    await waitFor(() => expect(linkAsset).toHaveBeenCalledWith("asset-1", "OCC-42"));
    expect(screen.getByText("Ocorrência vinculada: OCC-42")).toBeTruthy();
  });

  it("degrada somente o contexto de inventário quando o Motor está indisponível", async () => {
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={vi.fn().mockRejectedValue(new Error("offline"))} linkAsset={vi.fn()} inventoryUrl="https://inventory.local" />);
    fireEvent.change(screen.getByPlaceholderText(/buscar ativo/i), { target: { value: "poste" } });
    fireEvent.click(screen.getByRole("button", { name: /^buscar$/i }));
    expect(await screen.findByText(/inventário indisponível/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /tentar novamente/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});


describe("Inventory panel asynchronous context isolation", () => {
  it("clears the linked selection as soon as the query changes", async () => {
    const searchAssets = vi.fn().mockResolvedValueOnce([asset]).mockResolvedValueOnce([other]);
    const linkAsset = vi.fn().mockResolvedValue(undefined);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} linkAsset={linkAsset} inventoryUrl="https://inventory.local" />);
    search(asset.code);
    await select(asset.code);
    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    await screen.findByText("Ocorrência vinculada: OCC-42");
    fireEvent.change(screen.getByPlaceholderText(/buscar ativo/i), { target: { value: other.code } });
    expect(screen.queryByText(asset.code)).toBeNull();
    expect(screen.queryByText("Ocorrência vinculada: OCC-42")).toBeNull();
    expect(screen.queryByRole("link", { name: /abrir prontuário/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^buscar$/i }));
    await select(other.code);
    expect(screen.getByText(other.code)).toBeTruthy();
    expect(screen.getByRole("button", { name: /vincular à ocorrência/i })).toBeTruthy();
    expect(linkAsset).toHaveBeenCalledTimes(1);
  });

  it("ignores a late search response after the replacement search completes", async () => {
    const old = deferred<typeof asset[]>();
    const current = deferred<typeof asset[]>();
    const searchAssets = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} linkAsset={vi.fn()} inventoryUrl="" />);
    search(asset.code);
    search(other.code);
    await act(async () => current.resolve([other]));
    expect(screen.getByRole("button", { name: "Selecionar " + other.code })).toBeTruthy();
    await act(async () => old.resolve([asset]));
    expect(screen.queryByRole("button", { name: "Selecionar " + asset.code })).toBeNull();
    expect(screen.getByRole("button", { name: "Selecionar " + other.code })).toBeTruthy();
  });

  it("does not clear the current loading state or present a stale error on a late failure", async () => {
    const old = deferred<typeof asset[]>();
    const current = deferred<typeof asset[]>();
    const searchAssets = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} linkAsset={vi.fn()} inventoryUrl="" />);
    search(asset.code);
    search(other.code);
    await act(async () => old.reject(new Error("superseded")));
    expect(screen.queryByText(/inventário indisponível/i)).toBeNull();
    expect((screen.getByRole("button", { name: /buscando/i }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => current.resolve([other]));
    expect(screen.getByRole("button", { name: "Selecionar " + other.code })).toBeTruthy();
  });

  it("ignores late asset detail after a new search and selection", async () => {
    const old = deferred<typeof asset>();
    const searchAssets = vi.fn().mockResolvedValueOnce([asset]).mockResolvedValueOnce([other]);
    const loadAsset = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(other);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} loadAsset={loadAsset} linkAsset={vi.fn()} inventoryUrl="" />);
    search(asset.code);
    await select(asset.code);
    search(other.code);
    await select(other.code);
    await screen.findByText(other.code);
    await act(async () => old.resolve(asset));
    expect(screen.queryByText(asset.code)).toBeNull();
    expect(screen.getByText(other.code)).toBeTruthy();
  });

  it("rejects details with a different identifier rather than enabling the wrong link", async () => {
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={vi.fn().mockResolvedValue([asset])} loadAsset={vi.fn().mockResolvedValue(other)} linkAsset={vi.fn()} inventoryUrl="" />);
    search(asset.code);
    await select(asset.code);
    expect(await screen.findByText(/inventário indisponível/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /vincular à ocorrência/i })).toBeNull();
  });

  it("blocks edits, switching, repeated Enter and duplicate linking while a write is pending", async () => {
    const pending = deferred<void>();
    const searchAssets = vi.fn().mockResolvedValue([asset, other]);
    const linkAsset = vi.fn().mockReturnValue(pending.promise);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={searchAssets} linkAsset={linkAsset} inventoryUrl="" />);
    search(asset.code);
    await select(asset.code);
    const linkButton = screen.getByRole("button", { name: /vincular à ocorrência/i }) as HTMLButtonElement;
    fireEvent.click(linkButton);
    fireEvent.click(linkButton);
    const input = screen.getByPlaceholderText(/buscar ativo/i) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect((screen.getByRole("button", { name: /trocar ativo/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /^buscar$/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(searchAssets).toHaveBeenCalledTimes(1);
    expect(linkAsset).toHaveBeenCalledTimes(1);
    expect(linkAsset).toHaveBeenCalledWith(asset.id, "OCC-42");
    await act(async () => pending.resolve(undefined));
    expect(screen.getByText("Ocorrência vinculada: OCC-42")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /trocar ativo/i }));
    await select(other.code);
    expect(screen.queryByText("Ocorrência vinculada: OCC-42")).toBeNull();
    expect(screen.getByRole("button", { name: /vincular à ocorrência/i })).toBeTruthy();
  });

  it("does not mark a new occurrence linked when the old write resolves", async () => {
    const old = deferred<void>();
    const searchAssets = vi.fn().mockResolvedValueOnce([asset]).mockResolvedValueOnce([other]);
    const linkAsset = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(undefined);
    const props = { searchAssets, linkAsset, inventoryUrl: "" };
    const view = render(<AssetContextPanel incidentReference="OCC-42" {...props} />);
    search(asset.code);
    await select(asset.code);
    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    view.rerender(<AssetContextPanel incidentReference="OCC-43" {...props} />);
    expect(screen.queryByText(asset.code)).toBeNull();
    search(other.code);
    await select(other.code);
    await act(async () => old.resolve(undefined));
    expect(screen.queryByText("Ocorrência vinculada: OCC-43")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    await screen.findByText("Ocorrência vinculada: OCC-43");
    expect(linkAsset.mock.calls).toEqual([[asset.id, "OCC-42"], [other.id, "OCC-43"]]);
  });

  it("releases the write lock on error without automatically retrying or showing success", async () => {
    const linkAsset = vi.fn().mockRejectedValueOnce(new Error("lost response")).mockResolvedValueOnce(undefined);
    render(<AssetContextPanel incidentReference="OCC-42" searchAssets={vi.fn().mockResolvedValue([asset])} linkAsset={linkAsset} inventoryUrl="" />);
    search(asset.code);
    await select(asset.code);
    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    await screen.findByText(/inventário indisponível/i);
    expect(linkAsset).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Ocorrência vinculada: OCC-42")).toBeNull();
    expect((screen.getByRole("button", { name: /trocar ativo/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /vincular à ocorrência/i }));
    await screen.findByText("Ocorrência vinculada: OCC-42");
    expect(linkAsset.mock.calls).toEqual([[asset.id, "OCC-42"], [asset.id, "OCC-42"]]);
  });
});
