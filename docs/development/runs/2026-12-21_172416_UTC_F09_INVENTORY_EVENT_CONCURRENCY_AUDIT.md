# F09 — Consumidor M15: lotes corretivos F01/F02 (IDs da lista de falhas do Inventário)

- Data UTC: 2026-12-21_172416_UTC
- Central `jeffaxe81/dispatch`, branch `integration/master-30-frentes` exclusiva.
- SHA base `e81341a6cf6b7d7b094d4f4f98e72db7c8818693`.
- F01 (lock por evento) `e486d1055acdb320969aa8bb46da19429cc81821`.
- F02 (recuperação de auditoria) `941dbc3ced4682adf406e766f59595356ebd9878`, ref remota confirmada após fast-forward com lease; F01 é pai direto de F02. Ambos publicados no mesmo avanço de branch para um único workflow automático de qualidade.
- Baseline Qualidade 50855245084 SUCCESS, 4965/4965; R004 anterior 50851219306 SUCCESS, sem reexecução manual.

## F01 — Corrida de deduplicação
Código anterior verificava Set, aguardava upsertProjection e só então marcava evento, permitindo duas projeções concorrentes. Probe real do consumidor base com dependência sintética: 2 upserts, resultados processed/processed. Correção: reserva/filas por par JSON (tenantId,eventId) antes de I/O, liberação em finally inclusive falhas; entregas aguardam processamento e auditoria da chave. Diferentes pares não compartilham lock. Sem retry automático: uma entrega subsequente explícita pode prosseguir após falha de projeção. 5 regressões do consumidor + 1 HTTP real loopback no workflow.

## F02 — Falha entre projeção e auditoria
Base registrava evento como processado antes de confirmar auditoria; se audit rejeitava, replay retornava duplicate sem reparar o registro primário. Probe base confirmou. Correção: guardar recibo de auditoria pendente após retorno bem-sucedido da projeção (ou decisão ignored), repetir apenas a auditoria original no próximo reenvio explícito/entrega concorrente, com identidade e correlação originais; só marcar processado e remover recibo após auditoria retornar sucesso. Entregas posteriores continuam duplicate, com auditoria própria. Falhas repetidas preservam pendência; falha de auditoria de duplicate não reabre projeção. 6 regressões consumidor + 1 HTTP. Contrato REST inalterado (500 genérico na falha, 200 processed ao recuperar, 200 duplicate depois).
 
## Evidências
- `node --experimental-strip-types probe.mjs` no Node 24, executando o código real dos três estágios (base, F01, F02) com portas sintéticas: 12/12 asserts PASS, incluindo 2 reproduções na base, 16 entregas concorrentes, isolamento de tenant/evento, liberação após falha de projeção, repetição da auditoria primária, múltiplas falhas, reenvios concorrentes, ignored, duplicate e escopo por tenant. Sem afirmar homologação institucional.
- 13 regressões adicionadas nos dois commits; dependências React/Vitest/Express não instaladas localmente; execução no workflow.
- [Qualidade 50857201842](https://github.com/jeffaxe81/dispatch/actions/runs/50857201842) — PENDING na coleta: segurança e TypeScript PASS; recuperação isolada 156969182023 e runner 156969182710 PASS; etapa atual Executar testes locais; R7 opcional skipped.
- Central main `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`; Mobile main `b7da2d921fe19f2851d2684a9bc34f169a4b09fe`; Mobile integration `df1ccca637d2d94908c0bc2568c584bd203ae26b`; Motor main `32b9bfe8d9b6ac8be2d667a837861bd233801f18` reconfirmados inalterados. Sem migration, deploy, WSL ou force.

## Limites e próximos lotes
- Exclusão mútua, dedup e recibos são voláteis e por instância. Não garantem atomicidade distribuída, persistência após restart nem exatamente uma vez se dependências persistirem e então perderem confirmação (F06/F07/F08). Sink durável/idempotente por identidade canônica é necessário para essa garantia; o adapter M15 é exclusivamente de homologação, não produtivo.
- F03 (versões atrasadas), F04 (envelopes inválidos), F05 (eventId conflitante) continuam abertas nesta lista; não foram alteradas. Próximo lote proposto F03/F04, depois F05 e durabilidade, com evidências específicas.
- Homologação externa institucional e gate produção NO_GO. Rollback via revert dos dois commits em ordem inversa, sem migration.


### Homologação final combinada F01/F02 — 2026-12-21
- [Qualidade 50857201842/job 156969182679](https://github.com/jeffaxe81/dispatch/actions/runs/50857201842/job/156969182679) SUCCESS integral para SHA `941dbc3ced4682adf406e766f59595356ebd9878`, cujo pai direto é o F01 `e486d1055acdb320969aa8bb46da19429cc81821`. Logs verificados: 440/440 suítes, 4978/4978 testes (+13). Consumidor `assetInventoryEventConsumer.test.ts` 15/15, adapter HTTP `assetInventoryHomologation.test.ts` 5/5. Segurança, TypeScript, build, Docker e proteções offline PASS; runner 156969182710 e recuperação isolada 156969182023 PASS; R7 opcional skipped.
- F01/F02 PASS no escopo da instância de homologação. F03/F04/F05 e limites F06/F07/F08 mantidos abertos, NO_GO institucional/produtivo. Próximo lote F03/F04, sem repetir os aprovados.
