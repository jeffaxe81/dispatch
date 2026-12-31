import { describe, expect, it } from "vitest";
import { formatPtBR, t } from "./ptBR";

describe("catálogo pt-BR da interface operacional", () => {
  it("preserva rótulos, instruções de segurança e nomes acessíveis", () => {
    expect(t("field.pending.title")).toBe("Pendências não enviadas");
    expect(t("field.pending.ttl")).toBe("Ficam só nesta sessão por até 15 minutos.");
    expect(t("field.pending.reconcile")).toBe("Reconciliar fila");
    expect(t("field.offline.diffAria")).toBe("Diferenças do resumo offline");
    expect(t("field.location.toggleAria")).toBe("Ativar compartilhamento de localização");
    expect(t("field.ownership.returnReasonAria")).toBe("Motivo da devolução");
    expect(t("field.transition.queueFinish")).toBe("Guardar: concluir");
    expect(t("help.search.aria")).toBe("Buscar tópicos nos manuais e dúvidas frequentes");
    expect(t("sla.alerts.title")).toBe("Alertas e SLA");
  });

  it("preserva espaços e ordem em mensagens com formatação inline", () => {
    expect(t("field.access.roleCurrentPrefix") + "Supervisor" + t("field.access.roleRequiredMiddle") +
      t("field.access.roleRequiredLabel") + t("field.access.roleTeamSuffix"))
      .toBe("Seu perfil operacional atual é Supervisor. O acesso ao Aplicativo Agente exige o perfil Agente de Campo, vinculado a uma equipe.");
    expect(t("help.header.kicker")).toBe(" Base de conhecimento operacional");
    expect(t("help.guides.read")).toBe("Ler orientação ");
  });

  it("preserva os parâmetros e a redação dos formatos dinâmicos", () => {
    expect(formatPtBR.offlineComparison(2, 1, 3, 4)).toBe("Comparação: 2 alteração(ões) ou revisão não confirmada, 1 nova(s) atribuição(ões), 3 removida(s), 4 inalterada(s).");
    expect(formatPtBR.evidenceLimit(5)).toBe("Adicione até 5 fotos ou documentos por lote. JPEG, PNG, WEBP ou PDF, até 8 MB por arquivo.");
    expect(formatPtBR.activeConflict(2)).toBe("2 ocorrências ativas foram encontradas para a equipe. As ações de campo, evidências e compartilhamento de localização ficam bloqueados até o despacho/supervisão sanear a atribuição.");
    expect(formatPtBR.otherAgent(42)).toBe("Agente #42 — atendimento assumido por outro agente.");
    expect(formatPtBR.responsible("Você")).toBe("Responsável: Você");
    expect(formatPtBR.slaTask(7, "Aviso")).toBe("Tarefa #7 · Aviso");
    expect(formatPtBR.slaAssignee(42)).toBe("Responsável #42");
    expect(formatPtBR.slaAttempts("Sem responsável", 3)).toBe("Sem responsável · tentativas 3");
    expect(formatPtBR.searchResults(0)).toBe("0 resultado(s) encontrado(s)");
    expect(formatPtBR.favoritesCount(2)).toBe("2 salvo(s)");
  });
});
