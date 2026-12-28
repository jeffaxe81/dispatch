# Lote 1 — reconciliação final das pendências executáveis

- **Data UTC:** 2026-12-28
- **Escopo:** Central #266, #326 e PR #327; GPS persistente/sequenciado, offline/revisão/ABA e concorrência/rollback MySQL 8.4.
- **Branch autorizada:** `integration/master-30-frentes`
- **Central SHA verificado:** `228c32d10f8f46f59c8c4720f468f1dbc4a51269`
- **Mobile SHA verificado:** `33414e4b41fd172080fbfcfff4c176faef42ac19`
- **Main preservada:** Central `73a63aaa807c46d6805522ad0672cfa7ac8a7f0`; Mobile `e1cc3738fbe33140b11e629238a812491c754f5f`
- **GLOBAL:** **NO_GO**. Nenhum merge em `main`, deploy ou migração produtiva.

## Resultado executivo

A reconciliação não encontrou falha funcional nova comprovada nos requisitos executáveis deste lote. Não foi realizado patch de runtime nem alteração de contrato. As correções já incorporadas foram preservadas e não foram repetidos gates MySQL 8.4, carga, Android ou homologações físicas já aprovados, pois não houve regressão funcional nem mudança pertinente.

A #326 está fechada com aceite da correção específica de revisão/ABA, mas sua homologação permanece limitada ao fluxo web em MySQL 8.0.46 local. A #266 permanece aberta por gates externos e aceite integral. A PR #327 permanece `OPEN`, `DRAFT`, baseada em `main`; seu head é uma linha histórica ampla e não deve ser cherry-picked sobre a branch de integração.

## Matriz residual

| Issue | Requisito | Situação anterior | Correção realizada nesta rodada | SHA | CI/evidência | Pendência residual |
|---|---|---|---|---|---|---|
| #266 | Sequência GPS persistente, monotônica e com gaps seguros | Implementada e comprovada em Central/Mobile PWA | Nenhuma; preservada | `228c32d1` / Mobile `33414e4` | R004 MySQL 8.4 `52235658951`, 39/39; evidência Mobile F06; testes focados Central 4/4 e Mobile 13/13 | Par Mobile oficial/físico e aceite institucional ainda pendentes |
| #266 | UUID, replay/idempotência, duplicidade e ordem | Implementada e coberta por R004 e contratos do cliente | Nenhuma; preservada | mesmos SHAs | R004 anterior com marcadores de sequência/replay; testes Central 5/5 de captura e 4/4 de política | Homologação física e retenção/política institucional |
| #266 | Rollback, quota e concorrência entre instâncias | Corrigida em rodadas anteriores e comprovada no gate 8.4 | Nenhuma; não repetido sem regressão | `228c32d1` | R004 `52235658951`; `gpsRequestQuotaRollback.test.ts` 9/9; carga limitada documentada | Não confundir carga limitada com SLA ou aceite produtivo |
| #266 | Fence de revisão/ABA entre admissão e escrita | Falha ABA comprovada e corrigida antes desta rodada | Nenhuma; correção já incorporada em `064449c4` e presente na branch | `064449c4` contido na branch | Evidência `2026-12-28_055756_UTC_ISSUES266_297_GPS_REVISION_FENCE.md`; regressões Central 19/19 | Novo R004 do candidato e aceite externo permanecem gates separados |
| #326 / PR #327 | Reconciliação de revisão monotônica e redistribuição ABA | Corrigida e homologada em 7/7 cenários web | Nenhuma; preservada | `064449c4` | CI Qualidade `52144620861`; relatório `2026-12-27_1803_UTC_ISSUE326_OFFLINE_RECONCILE_HOMOLOGATION.md`; testes offline Central 26+13+11 | Android físico, MySQL 8.4 específico da homologação e replay durável continuam fora da correção aceita |
| #326 / PR #327 | Fila offline durável e reenvio automático | Não implementada deliberadamente; produto evita replay cego de mutações | Nenhuma; não implementar sem requisito/contrato aprovado | — | PR #327 declara explicitamente que não implementa replay automático, fila de comandos ou idempotência de escrita durável; `agentOffline*` é read-only/reconciliação | Classificar como pendência de produto/gate separado, não como regressão desta rodada |
| #326 / PR #327 | Identidade da pendência, proteção contra remoção tardia e ABA | Corrigida anteriormente | Nenhuma; preservada | `e9b7321` e `064449c4` | Evidência P0 #320; testes focados passaram | Aceite operacional Android permanece pendente |
| #266 / Central-Mobile | Integração efetiva do Mobile oficial | PWA/Chromium comprovado; Android/institucional não equivalente | Nenhuma; não declarar homologação física | — | Evidência F06 e marcadores PWA; Mobile 52/52 focados | Necessário ensaio oficial autorizado em Android/aparelho físico |
| #266 | Smoke de transferência entre tenants | Smoke reportou 403 onde o fixture esperava 200 | Nenhuma: inspeção mostrou fixture inconsistente; equipe foi movida para tenant B enquanto a ocorrência permaneceu no tenant A | — | `mobile-homologation-http-smoke.ts:438-443`; autorização fail-closed é esperada | Corrigir o fixture somente em lote próprio de homologação, não relaxar isolamento tenant |
| #266 / #326 | Persistência temporal em milissegundos e isolamento tenant | Implementados e comprovados por contratos/R004 | Nenhuma; preservados | — | `teamLocationPrecision.test.ts` 3/3; R004 e evidências anteriores | Aceite institucional/produção pendente |

## Validação executada nesta reconciliação

- Central: **90/90 testes focados aprovados**, em 8 arquivos: sequência, capture identity, precisão, quota/rollback, concorrência de transição, offline snapshot, reconciliação e pendências ABA.
- Mobile: **52/52 testes focados aprovados**, em 3 arquivos: ledger de tentativas GPS, recovery buffer e recuperação do hook após restart/retry manual.
- Total novo desta rodada: **142/142 testes aprovados**.
- Gates preservados sem repetição: R004 MySQL 8.4 `52235658951` (39/39), R004 anterior `52162661525` (38/38), CI Qualidade `52235658893` (5.142/5.142), CI #326 `52144620861` e homologação web #326 7/7.
- O teste Mobile emitiu aviso de engine local Node `22.23.4` versus requisito `>=24`; a instalação automática também reportou `ERR_PNPM_IGNORED_BUILDS` para `esbuild`, mas o Vitest executado terminou com 52/52 PASS. Isso não é apresentado como novo gate de release.

## Classificação e contagens

- **Requisitos corrigidos nesta rodada:** 0; não houve falha comprovada nova.
- **Requisitos já corrigidos/comprovados e não repetidos:** GPS sequenciado, idempotência/replay, quota/rollback, fence ABA, reconciliação #326, identidade de pendência e contratos de milissegundos/tenant.
- **Falhas funcionais remanescentes comprovadas:** 0 nesta reconciliação.
- **Contornos/decisões documentados:** offline permanece read-only/manual para impedir replay cego; o smoke de 403 possui fixture incompatível, não falha de autorização.
- **Bloqueios externos:** Android/aparelho físico, autenticação/institucional, aceite operacional, retenção/LGPD e critérios de release V1.0.
- **Conclusão técnica verificável:** 100% das lacunas executáveis encontradas nesta rodada (nenhuma aberta); isso não equivale a aceite integral do Lote 1.
- **Homologação operacional do lote atual:** não concluída; a evidência web 7/7 da #326 e os testes PWA não substituem homologação Mobile física/institucional.

## Estado GitHub e próximos passos estritamente necessários

1. Manter #266 aberta até aceite integral e gates externos; não fechar artificialmente.
2. Manter #326 fechada apenas para a correção específica já aceita; sua ressalva MySQL 8.4/Android continua documentada.
3. Manter PR #327 aberta e draft; não fazer merge em `main` nem cherry-pick da linha histórica ampla.
4. Se o produto exigir fila offline durável/reenvio automático, abrir ou autorizar requisito/contrato específico antes de implementar; não introduzir isso sob #326 já encerrada.
5. Para o smoke de transferência, preparar fixture que transfira também a ocorrência/escopo para o tenant de destino, ou esperar 403; nunca alterar a autorização para fazer o teste passar.
6. Executar somente os gates externos autorizados (Android físico/institucional e aceite operacional) quando houver ambiente e credenciais apropriados.
