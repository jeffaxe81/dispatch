# Homologação operacional — Reconciliação offline e redistribuição ABA (#326)

- **Data UTC:** `2026-12-27T18:03:03Z`
- **Branch:** `integration/master-30-frentes`
- **SHA funcional homologado:** `064449c4b435880dd877caecef826813816d8883` (`fix(dispatch): reconcile offline revisions and ABA redistribution (#326)`)
- **Workflow CI Qualidade (Node 24):** [Run `52144620861`](https://github.com/jeffaxe81/dispatch/actions/runs/52144620861) — `success` em todos os jobs (`Diagnóstico do runner de integração`, `Homologação isolada da imagem de recuperação`, `Instalação, testes e build`)
- **Classificação do laboratório:** artefato compilado real (`pnpm build` -> `dist/index.js` + `dist/public`), navegador real (`Chromium 156.0.8078.129` via Playwright), banco MySQL real (`8.0.46-0ubuntu0.24.04.6`, schema migrado via `pnpm db:migrate` em base isolada efêmera, dados 100% sintéticos). **Não substitui gate final de release V1.0 nem homologação R004 em MySQL 8.4.**

## Ambiente e comandos executados

- Runtime local do laboratório: Node `v22.23.4` (Node 24 validado no CI Qualidade `52144620861`), MySQL `8.0.46-0ubuntu0.24.04.6`, `Chromium 156.0.8078.129`.
- Preparação da base e artefato:
  - `pnpm db:migrate` (todas as migrations Drizzle aplicadas com sucesso em base isolada vazia)
  - `pnpm build` (artefato de produção compilado com sucesso)
  - Servidor iniciado com `NODE_ENV=production node dist/index.js` em `http://127.0.0.1:3126`
- Provisionamento 100% via API tRPC autenticada (admin bootstrap local -> organização sintética -> permissões `occurrences.view`, `occurrences.transition`, `occurrences.close`, `teams.view` -> papel `agente_campo` com escopo `equipe` -> equipe `EQ-H326` -> dois agentes sintéticos).

## Matriz de cenários homologados (7/7 PASS)

| Cenário | Descrição operacional | Resultado | Evidência verificada (UI + rede + MySQL) |
| --- | --- | --- | --- |
| **OP-1** | Fluxo offline → guarda pendência → reconexão sem replay automático → clique duplo síncrono em `Enviar pendência` | **PASS** | `0` envios automáticos ao reconectar; exatamente `1` requisição `incidents.transition` no clique duplo; MySQL atualizado para `pausada`, `status_revision: 4 -> 5`, `responsible_agent_id = 2`; `1` evento `pausada` em `incident_events`; fila limpa. |
| **OP-2** | Ocorrência redistribuída para outro agente (`incidents.changeOwnership` `redistribute`) antes do clique de envio | **PASS** | Revalidação pré-envio bloqueou o envio (`0` requisições `incidents.transition`); alerta determinístico de redistribuição exibido; pendência e nota preservadas com `conflict.reason = "redistributed"` (`serverRevision = 5`, `serverResponsibleAgentId = 3`); MySQL intacto. |
| **OP-3** | Ciclo ABA puro (`agente 1 -> agente 2 -> agente 1`: mesmo status `em_atendimento`, mesmo agente, `status_revision: 4 -> 6`) | **PASS** | Detectado em ambos os fluxos: `AgentOfflinePanel` exibiu `revisão: 4 → 6; mesmo status não confirma a mesma atribuição` e `AgentPendingTransitions` marcou `data-reconcile-state="conflict"` / `data-conflict-reason="aba_revision_mismatch"`, botão `Enviar pendência` desabilitado, nota preservada, MySQL intacto. |
| **OP-4** | Ciclo ABA atingindo o mesmo `nextStatus` (`em_atendimento -> pausada -> em_atendimento -> pausada`, `status_revision: 4 -> 7`) | **PASS** | Classificado como `conflict` (`aba_revision_mismatch`), não como falso `applied`; botão `Enviar pendência` desabilitado; pendência e nota preservadas. |
| **OP-5** | Queda de rede após persistência real no MySQL (`status = pausada`, `rev = 5`) + clique em `Reconciliar fila` | **PASS** | Alerta `Envio não confirmado` preservou a pendência; `Reconciliar fila` leu estado autoritativo (`rev = expected + 1`, `status = nextStatus`, mesmo agente) e classificou exatamente como `applied`, mantendo envio bloqueado; exatamente `1` requisição `incidents.transition` e `1` evento `pausada` em `incident_events`. |
| **OP-6** | Devolução de posse (`incidents.changeOwnership` `release`, `responsible_agent_id = NULL`, `ownership_claim_required = 1`, `rev = 5`) | **PASS** | Classificado como `conflict` (`ownership_claim_required`); botão `Enviar pendência` desabilitado; `0` requisições `incidents.transition`; pendência e nota preservadas; MySQL intacto (`NULL`, `ownership_claim_required = 1`). |
| **OP-7** | Logout real pela interface (`Sair`) + integridade de runtime e auditoria | **PASS** | Botão `Sair` redirecionou para `/login` e limpou todas as chaves `dispatch.offline.*` do `sessionStorage`; `pageErrors = 0`; `83` registros de auditoria (`resource_type = 'incident'`) gravados em `audit_logs`. |

## Limitações, riscos e status

- **MySQL 8.4 (R004):** esta homologação operacional local executou em MySQL `8.0.46` (pacote do ambiente sandbox); a aderência específica ao MySQL `8.4` segue coberta pelos workflows CI dedicados (`r004-mysql-homologation.yml`).
- **Escopo:** homologação cobriu a tela web do agente (`/agente` — `AgentOfflinePanel` e `AgentPendingTransitions`). App Android / dispositivo físico e release para produção permanecem fora deste lote.
- **Release / `main`:** nenhuma alteração na `main`, nenhum merge e nenhum deploy executados. Produção permanece **NO-GO** até conclusão do gate V1.0.
