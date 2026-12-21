# F06/F08 — Concorrência e escopo do painel web do Inventário

- Data UTC: 2026-12-21_171419_UTC
- Central `jeffaxe81/dispatch`, branch exclusiva `integration/master-30-frentes`.
- SHA inicial `5862a6eeda3a1b3641480b24724e2333d025c0bd`; candidato corretivo publicado e ref confirmada `068e7d142f5eafd7e065f91030022b60bc36efe2`.
- Baseline homologado: Qualidade 50853278018 SUCCESS, 4951/4951; R004 50851219306 previamente aprovado. Não reexecutados manualmente.

## Falhas observadas no código anterior
- Edição/nova pesquisa não descartava seleção, confirmação ou resultados já obtidos. O botão de busca podia deixar o ativo antigo selecionado; Enter ignorava o estado de carregamento.
- Busca e detalhe assíncronos atualizavam estado e loading sem identificar a operação vigente, permitindo resposta/erro tardio sobre o novo contexto.
- Durante POST, troca de ativo e nova pesquisa estavam liberadas; confirmação tardia poderia marcar outro ativo. A mesma instância React não reiniciava estado ao mudar referência, incluindo diálogo de mapa.
- Troca de empresa via TenantBoundaryShell recarrega a página no código consultado; não houve mudança desse fluxo.

## Correção
- Novo escopo de tickets por instância em `assetContextRequestScope.ts` permite substituir leitura somente após invalidá-la, impede concorrência conflitante e rejeita finalização de ticket obsoleto. Lock síncrono durante POST; nenhuma repetição automática.
- `AssetContextPanel.tsx`: limpa seleção/feedback na edição e pesquisa, protege todas as transições assíncronas, impede comandos conflitantes e detalhe incompatível, permite retry explícito após falha. Enter impede submissão acidental.
- `IncidentAssetContext.tsx` e painel com instância chaveada por ocorrência; mapa e mutações do contexto anterior são descartados sem cancelar POST que já possa estar persistido.
- Nenhuma alteração de API, idempotência do Motor, banco, Mobile ou produção.

## Evidências
- Execução local Node 24.24.0 importou o módulo de escopo TS nativamente; 6/6 asserts PASS para exclusão mútua, invalidação de leitura, escrita, reset, escopos distintos e erro tardio. Tentativa de `node --check` no TS falhou por parser do modo check; import/execução funcionou; não equivale a typecheck nem teste UI.
- 14 novos testes (5 helper, 8 painel, 1 contexto/mapa) adicionados; regressões UI com promises controladas e React Testing Library. Execução completa no workflow, não executada localmente por ausência das dependências React/Vitest.
- [Qualidade 50855245084](https://github.com/jeffaxe81/dispatch/actions/runs/50855245084) — PENDING no instante da coleta: segurança, TypeScript, testes locais, auditoria de evidências, proteção offline e build PASS; recuperação isolada 156962377363 e runner 156962377261 PASS; Docker do job 156962376653 em andamento; R7 opcional skipped.
- refs protegidas reconfirmadas: Central main `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`; Mobile main `b7da2d921fe19f2851d2684a9bc34f169a4b09fe`, Mobile integration `df1ccca637d2d94908c0bc2568c584bd203ae26b`; Motor main `32b9bfe8d9b6ac8be2d667a837861bd233801f18`. Sem force, WSL, deploy ou mudança produtiva.

## Próxima falha comprovada
`server/assetInventoryEventConsumer.ts`: dedup testa Set antes de await upsertProjection, só registra eventId depois. Probe Node com fixture e duas chamadas concorrentes ao consumidor real no SHA base retornou `upsertCalls=2`, status processed/processed; esperado 1 projeção. Próximo lote: deduplicação concorrente, consistência de auditoria e ordenação de versões com testes; avaliar limites de persistência sem afirmar durabilidade distribuída (adaptador atual de homologação). 
Gates institucionais permanecem NO_GO; cliente não cancela POST já recebido pelo Motor. Revert do candidato é rollback sem migration.


### Homologação final do candidato 068e7d1 — 2026-12-21
- [Qualidade 50855245084/job 156962376653](https://github.com/jeffaxe81/dispatch/actions/runs/50855245084/job/156962376653) SUCCESS integral no SHA exato `068e7d142f5eafd7e065f91030022b60bc36efe2`. Logs verificados: 440/440 suítes, 4965/4965 testes (+14). `AssetContextPanel.test.tsx` 10/10, `assetContextRequestScope.test.ts` 5/5, `IncidentAssetContext.test.tsx` 1/1. Segurança, TypeScript, build, Docker e proteção offline PASS; runner 156962377261 e recuperação isolada 156962377363 PASS; R7 opcional skipped. 
- Sem deploy e sem alteração das branches protegidas; gates externos NO_GO. Próximo lote: dedup concorrente no consumidor de eventos (projeção duplicada comprovada), ordenação de versões e integridade da auditoria.
