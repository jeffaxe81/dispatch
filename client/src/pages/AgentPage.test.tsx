import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const defaultRows = [{ incident: { id: 12, code: "OCO-12", category: "Atendimento", priority: "alta", status: "em_atendimento", address: "Rua Central, 10", description: "Verificar situação." } }];
const mocks = vi.hoisted(() => ({ interval: 0, isOnline: true, upload: vi.fn(), transition: vi.fn(), transitionAsync: vi.fn(), ownership: vi.fn(), invalidate: vi.fn(), refetch: vi.fn(), uploadError: null as Error | null, currentUser: { id: 8, teamId: 4 as number | null, operationalRole: "agente", active: true }, permissions: ["occurrences.view", "occurrences.transition"], rows: [] as any[] }));

vi.mock("@/components/DashboardLayout", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/QueryState", () => ({ QueryState: () => null }));
vi.mock("@/components/RefreshControls", () => ({ RefreshControls: () => <button>Atualizar</button> }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mocks.currentUser }) }));
vi.mock("@/hooks/useNetworkConnectivity", () => ({ useNetworkConnectivity: () => mocks.isOnline }));
vi.mock("@/hooks/useAgentLocation", () => ({ useAgentLocation: () => ({ state: "idle", message: "" }) }));
vi.mock("@/hooks/useRefreshSettings", () => ({ useRefreshSettings: () => ({ interval: mocks.interval, setInterval: vi.fn() }) }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ incidents: { list: { invalidate: mocks.invalidate }, timeline: { invalidate: mocks.invalidate }, evidence: { list: { invalidate: mocks.invalidate } } }, dashboard: { summary: { invalidate: mocks.invalidate } } }),
    tenant: { selection: { useQuery: () => ({ data: { activeOrganizationId: 2 }, isLoading: false }) } },
    access: { me: { useQuery: () => ({ data: { permissions: mocks.permissions }, isLoading: false }) } },
    incidents: {
      list: { useQuery: () => ({ data: { rows: mocks.rows.length ? mocks.rows : defaultRows }, isLoading: false, isFetching: false, error: null, refetch: mocks.refetch }) },
      respondToAssignment: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      changeOwnership: { useMutation: () => ({ mutate: mocks.ownership, isPending: false, error: null }) },
      transition: { useMutation: () => ({ mutate: mocks.transition, mutateAsync: mocks.transitionAsync, isPending: false, error: null }) },
      evidence: {
        list: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
        upload: { useMutation: () => ({ mutateAsync: mocks.upload, isPending: false, error: mocks.uploadError }) },
      },
    },
  },
}));

import AgentPage from "./AgentPage";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.isOnline = true; mocks.interval = 0; mocks.uploadError = null; mocks.currentUser = { id: 8, teamId: 4, operationalRole: "agente", active: true }; mocks.permissions = ["occurrences.view", "occurrences.transition"]; mocks.rows = []; window.sessionStorage.clear(); });

describe("AgentPage evidências", () => {
  it("aceita múltiplos anexos e prepara um envio individual para cada arquivo do lote", async () => {
    const user = userEvent.setup();
    render(<AgentPage />);

    expect(screen.getByText("Evidências e anexos")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /selecionar arquivos/i }));
    const file = new File(["%PDF-1.7\nconteudo"], "registro.pdf", { type: "application/pdf" });
    const image = new File([new Uint8Array([0xff, 0xd8, 0xff])], "foto.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText(/selecionar fotos ou documentos/i), { target: { files: [file, image] } });
    expect(screen.getByText("registro.pdf")).toBeTruthy();
    expect(screen.getByText("foto.jpg")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /enviar 2 arquivo/i }));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
    expect(mocks.upload.mock.calls[0][0]).toMatchObject({ incidentId: 12, fileName: "registro.pdf", contentType: "application/pdf" });
    expect(mocks.upload.mock.calls[1][0]).toMatchObject({ incidentId: 12, fileName: "foto.jpg", contentType: "image/jpeg" });
    expect(screen.getByText(/registro\.pdf — Enviado e auditado/i)).toBeTruthy();
    expect(screen.getByText(/foto\.jpg — Enviado e auditado/i)).toBeTruthy();
  });

  it("bloqueia na interface um arquivo fora dos formatos permitidos", async () => {
    const user = userEvent.setup();
    render(<AgentPage />);

    await user.click(screen.getByRole("button", { name: /selecionar arquivos/i }));
    const file = new File(["conteúdo"], "anotacao.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText(/selecionar fotos ou documentos/i), { target: { files: [file] } });
    expect(screen.getByRole("alert").textContent).toMatch(/anotacao\.txt: formato não permitido/i);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("exibe a falha devolvida pelo servidor no envio de evidência", () => {
    mocks.uploadError = new Error("O armazenamento de evidências está indisponível.");
    render(<AgentPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/armazenamento de evidências está indisponível/i);
  });

  it("explica que o Agente de Campo precisa de uma equipe vinculada", () => {
    mocks.currentUser = { id: 8, teamId: null, operationalRole: "agente", active: true };
    render(<AgentPage />);
    expect(screen.getByText("Agente de Campo sem equipe")).toBeTruthy();
    expect(screen.getByText(/nenhuma equipe foi vinculada/i)).toBeTruthy();
  });

  it("explica quando o perfil operacional ainda não é Agente de Campo", () => {
    mocks.currentUser = { id: 8, teamId: 4, operationalRole: "administrador", active: true };
    render(<AgentPage />);
    expect(screen.getByText("Perfil de campo não selecionado")).toBeTruthy();
    expect(screen.getByText(/exige o perfil/i)).toBeTruthy();
  });

  it("explica quando o vínculo não contém as permissões de campo", () => {
    mocks.permissions = ["occurrences.view"];
    render(<AgentPage />);
    expect(screen.getByText("Permissões de campo incompletas")).toBeTruthy();
    expect(screen.getByText(/occurrences\.transition/i)).toBeTruthy();
  });
  it("bloqueia ações operacionais quando existem duas ocorrências ativas para a equipe", () => {
    mocks.rows = [
      { incident: { id: 12, code: "OCO-12", category: "Atendimento", priority: "alta", status: "em_atendimento", address: "Rua Central, 10", description: "Verificar situação." } },
      { incident: { id: 13, code: "OCO-13", category: "Apoio", priority: "media", status: "aceita", address: "Rua Sul, 20", description: "Apoiar atendimento." } },
    ];
    render(<AgentPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/conflito operacional/i);
    expect(screen.getByText(/2 ocorrências ativas/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /concluir/i })).toBeNull();
    expect(screen.queryByLabelText(/ativar compartilhamento de localização/i)).toBeNull();
  });

});

describe("AXED-F046 — falha de rede sem replay automático", () => {
  it("mostra aviso e bloqueia mudanças de status e envio, preservando o rascunho local", () => {
    mocks.isOnline = false;
    render(<AgentPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/Sem conexão/);
    fireEvent.change(screen.getByPlaceholderText(/Atualização operacional/i), {target: {value: "Atendimento confirmado em campo"}});
    // #320: offline o botão apenas guarda a pendência; nada chama o servidor.
    fireEvent.click(screen.getByRole("button", {name:/Guardar: concluir/i}));
    expect(mocks.transition).not.toHaveBeenCalled();
    expect(mocks.transitionAsync).not.toHaveBeenCalled();
    expect(screen.getByRole("button", {name:/Selecionar arquivos/i}).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", {name:/Guardar rascunho/i})).toBeTruthy();
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("mantém a confirmação de despacho suspensa sem conexão", () => {
    mocks.isOnline = false;
    mocks.rows = [{incident:{id:12,code:"OCO-12",category:"Atendimento",priority:"alta",status:"despachada",address:"Rua",description:"Ação"}}];
    render(<AgentPage />);
    expect(screen.getByRole("button", {name:/Aceitar despacho/i}).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", {name:/Recusar/i}).hasAttribute("disabled")).toBe(true);
  });
});


describe("AXED-F046 — revalidação obrigatória após reconexão", () => {
  it("mantém ações bloqueadas até o servidor confirmar a lista atual", async () => {
    let resolveRefetch!: (value: any) => void;
    mocks.refetch.mockImplementationOnce(() => new Promise(resolve => {resolveRefetch = resolve;}));
    const view = render(<AgentPage />);
    mocks.isOnline = false;
    view.rerender(<AgentPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/Sem conexão/);
    mocks.isOnline = true;
    view.rerender(<AgentPage />);
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Conexão restabelecida/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Atualização operacional/i), {target:{value:"Reavaliação de campo"}});
    expect(screen.getByRole("button", {name:/Concluir/i}).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", {name:/Guardar rascunho/i})).toBeTruthy();
    resolveRefetch({data:{rows:defaultRows},error:null});
    await waitFor(() => expect(screen.queryByText(/Conexão restabelecida/)).toBeNull());
    expect(screen.getByRole("button", {name:/Concluir/i}).hasAttribute("disabled")).toBe(false);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("permanece bloqueado após falha e oferece revalidação manual", async () => {
    mocks.refetch.mockResolvedValueOnce({data:undefined,error:new Error("offline")});
    const view=render(<AgentPage />);
    mocks.isOnline=false; view.rerender(<AgentPage />);
    mocks.isOnline=true; view.rerender(<AgentPage />);
    await waitFor(() => expect(screen.getByText(/Não foi possível atualizar as atribuições/)).toBeTruthy());
    expect(screen.getByRole("button", {name:/Revalidar atribuições/i})).toBeTruthy();
    expect(screen.getByRole("button", {name:/Concluir/i}).hasAttribute("disabled")).toBe(true);
  });
});

describe("AXED-F046 — respostas atrasadas e oscilação da conexão", () => {
  it("resposta antiga não autoriza operações depois de nova desconexão", async () => {
    let first!: (value:any)=>void;
    let second!: (value:any)=>void;
    mocks.refetch.mockImplementationOnce(()=>new Promise(resolve=>{first=resolve;}))
      .mockImplementationOnce(()=>new Promise(resolve=>{second=resolve;}));
    const view=render(<AgentPage />);
    mocks.isOnline=false; view.rerender(<AgentPage />);
    mocks.isOnline=true; view.rerender(<AgentPage />);
    await waitFor(()=>expect(mocks.refetch).toHaveBeenCalledTimes(1));
    mocks.isOnline=false; view.rerender(<AgentPage />);
    mocks.isOnline=true; view.rerender(<AgentPage />);
    await waitFor(()=>expect(mocks.refetch).toHaveBeenCalledTimes(2));
    first({data:{rows:defaultRows},error:null});
    await waitFor(()=>expect(screen.getByText(/Conexão restabelecida/)).toBeTruthy());
    expect(screen.getByRole("button",{name:/Concluir/i}).hasAttribute("disabled")).toBe(true);
    second({data:{rows:defaultRows},error:null});
    await waitFor(()=>expect(screen.queryByText(/Conexão restabelecida/)).toBeNull());
  });
});


describe("posse explícita no aplicativo agente", () => {
  it("bloqueia transições e evidências após devolução, solicita posse com revisão", () => {
    mocks.rows = [{incident:{...defaultRows[0].incident,statusRevision:9,responsibleAgentId:null,ownershipClaimRequired:true}}];
    render(<AgentPage />);
    expect(screen.queryByRole("button",{name:/Concluir/i})).toBeNull();
    expect(screen.queryByText("Evidências e anexos")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Assumir atendimento"}));
    expect(mocks.ownership).toHaveBeenCalledWith({action:"claim",incidentId:12,expectedStatusRevision:9,reason:"Atendimento assumido pelo agente."});
  });
  it("exige motivo de devolução e usa a revisão observada", () => {
    mocks.rows = [{incident:{...defaultRows[0].incident,statusRevision:10,responsibleAgentId:8}}];
    render(<AgentPage />);
    const button=screen.getByRole("button",{name:"Devolver atendimento"});
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Motivo da devolução"),{target:{value:"Troca de plantão"}});
    fireEvent.click(button);
    expect(mocks.ownership).toHaveBeenCalledWith({action:"release",incidentId:12,expectedStatusRevision:10,reason:"Troca de plantão"});
  });
});

describe("modo de atualização do agente", () => {
  it("no modo manual avisa e permite consultar novos despachos", () => {
    render(<AgentPage />);
    expect(screen.getByText(/novos despachos só aparecem ao atualizar/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar despachos" }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });
  it("no modo automático não mostra o aviso manual", () => {
    mocks.interval = 10_000;
    render(<AgentPage />);
    expect(screen.queryByRole("button", { name: "Atualizar despachos" })).toBeNull();
  });
});

describe("AgentPage fila offline (#320)", () => {
  const rows = [{ incident: { ...defaultRows[0].incident, statusRevision: 3, responsibleAgentId: 8 } }];

  it("guarda offline e só envia após revalidar e confirmar", async () => {
    const user = userEvent.setup();
    mocks.rows = rows;
    mocks.isOnline = false;
    mocks.refetch.mockResolvedValue({ data: { rows }, error: null });
    mocks.transitionAsync.mockResolvedValue({});
    const view = render(<AgentPage />);
    await user.type(screen.getByPlaceholderText(/atualização operacional/i), "Aguardando apoio");
    await user.click(screen.getByRole("button", { name: /guardar: pausar/i }));
    expect(screen.getByText("Pendências não enviadas")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Enviar pendência" }) as HTMLButtonElement).disabled).toBe(true);

    mocks.isOnline = true;
    view.rerender(<AgentPage />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Enviar pendência" }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.transitionAsync).not.toHaveBeenCalled();
    expect(mocks.transition).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Enviar pendência" }));
    await waitFor(() => expect(screen.queryByText("Pendências não enviadas")).toBeNull());
    expect(mocks.transitionAsync).toHaveBeenCalledTimes(1);
    expect(mocks.transitionAsync).toHaveBeenCalledWith({ incidentId: 12, nextStatus: "pausada", expectedStatus: "em_atendimento", expectedStatusRevision: 3, note: "Aguardando apoio" });
  });

  it("#326 — impede envio da pendência quando ocorrência foi redistribuída ou sofreu revisão ABA antes do envio", async () => {
    const user = userEvent.setup();
    mocks.rows = rows;
    mocks.isOnline = false;
    const redistributedRows = [{ incident: { ...rows[0].incident, status: "em_atendimento", statusRevision: 5, responsibleAgentId: 99 } }];
    mocks.refetch
      .mockResolvedValueOnce({ data: { rows }, error: null })
      .mockResolvedValueOnce({ data: { rows: redistributedRows }, error: null });
    const view = render(<AgentPage />);
    await user.type(screen.getByPlaceholderText(/atualização operacional/i), "Aguardando reforço");
    await user.click(screen.getByRole("button", { name: /guardar: pausar/i }));

    mocks.isOnline = true;
    view.rerender(<AgentPage />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Enviar pendência" }) as HTMLButtonElement).disabled).toBe(false));

    await user.click(screen.getByRole("button", { name: "Enviar pendência" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/redistribuída/i));
    expect(mocks.transitionAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/Aguardando reforço/)).toBeTruthy();
  });
});
