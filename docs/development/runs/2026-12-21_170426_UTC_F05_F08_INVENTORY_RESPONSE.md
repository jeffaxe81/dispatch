# F05/F08 — Validação das respostas do Inventário e reconciliação de vínculos

- Data UTC: 2026-12-21T17:04:26Z
- Repositório: `jeffaxe81/dispatch`; branch exclusiva `integration/master-30-frentes`.
- SHA inicial: `bf602b00c911882c23db56ae476fd5f33a43755c`.
- Candidato corretivo publicado e ref confirmada: `20c524b0babceb81baa9fe338e99dbd44b73d488`.
- Contrato produtor: `jeffaxe81/motor` main `32b9bfe8d9b6ac8be2d667a837861bd233801f18` (somente leitura), `src/http/app.ts`, `src/domain/asset.ts`, `src/application/assetService.ts`, `src/adapters/inMemoryAssetRepository.ts`, `src/persistence/postgresAssetRepository.ts`.
- Provedor realmente retorna tenantId nos ativos, localizações e referências. O índice/lookup de idempotência no Motor inclui tenantId, assetId e idempotencyKey; manter a chave histórica de ocorrência evita duplicar vínculos preexistentes.

## Falhas comprovadas e correções
1. Cliente convertia JSON em tipo TypeScript sem validação em runtime, aceitando detalhe de outro tenant, página mista e confirmação de referência incompatível. Agora valida identidade e estrutura, rejeita a página inteira em caso de inconsistência, valida identificador e campos da confirmação de POST, inclusive chave e origem.
2. Campos arbitrários do documento de ativo poderiam chegar ao contexto da ocorrência, inclusive coordenadas que sobreviveriam se a localização fosse 404. Projeção explícita de resumo/contexto e localização separada, com limites de latitude/longitude; não retorna metadados internos. A confirmação de vínculo também é projetada.
3. JSON sintaticamente inválido agora gera erro genérico `asset_inventory.invalid_response`, status interno 502 e retryable false; router traduz para SERVICE_UNAVAILABLE sem payload, preserva 404 genuíno de localização e não repete POST.
4. Preservada a chave `tenant:occurrence:reference`; teste de resposta perdida e reenvio explícito para o mesmo ativo e ativo distinto exerce a semântica do provedor em fixture, não altera Motor ou dados.

## Evidências
- Node 24.24.0: `node --experimental-strip-types --check` nos quatro arquivos TypeScript: PASS 4/4.
- `node --experimental-strip-types probe.mjs` com servidor HTTP loopback sintético: 15/15 checagens PASS, incluindo 3 reproduções no código anterior (detalhe de outro tenant, página mista e confirmação de referência divergente), rejeição dessas respostas no novo cliente, coordenadas, projeção, vazio válido, JSON inválido, preservação de 404 e simulação de perda de confirmação com replay explícito e duas referências distintas. Probe não é homologação institucional.
- Cobertura adicionada em `server/assetInventoryClient.test.ts` e `server/assetInventoryRouter.test.ts`: 30 casos parametrizados/individuais adicionais. Fixtures positivas ajustadas ao contrato real.
- [Qualidade 50853278018](https://github.com/jeffaxe81/dispatch/actions/runs/50853278018) — PENDING no instante da coleta: segurança, TypeScript, testes locais, auditoria de evidências, proteção offline e build PASS; recuperação isolada 156955629792 e runner 156955629234 PASS; Docker do job 156955629469 em andamento; R7 opcional skipped.
- R004 anterior 50851219306 aprovado, sem repetição manual de homologação MySQL; nenhum schema ou código MySQL alterado.
- Main Central `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`, main Mobile `b7da2d921fe19f2851d2684a9bc34f169a4b09fe` e integration Mobile `df1ccca637d2d94908c0bc2568c584bd203ae26b` reconfirmados; Motor main inalterado. Sem deploy, WSL ou force push.

## Pendências e limites
- Externa: validação institucional do emissor/credenciais e mapeamento de tenants, confirmação de vínculo e replay com o Motor implantado; NO_GO externo. Não há garantia de atomicidade distribuída/cancelamento de comando já recebido pelo Motor.
- Próxima falha para correção: painel web `client/src/components/AssetContextPanel.tsx` mantém seleção ao iniciar nova pesquisa e permite trocar ativo enquanto vínculo anterior ainda está em andamento; a confirmação tardia pode marcar o ativo/contexto errado. Reproduzir e corrigir com regressões de pesquisa/seleção/vínculo e mudança de ocorrência antes da liberação. Não repetir homologações aprovadas.
- Rollback: revert do candidato e evidências em branch de integração; sem migration ou alteração de dados.


### Homologação final do candidato 20c524b — 2026-12-21
- [Qualidade 50853278018/job 156955629469](https://github.com/jeffaxe81/dispatch/actions/runs/50853278018/job/156955629469) SUCCESS integral no SHA exato `20c524b0babceb81baa9fe338e99dbd44b73d488`. Logs verificados: 438/438 suítes, 4951/4951 testes, `assetInventoryClient.test.ts` 34/34 e `assetInventoryRouter.test.ts` 17/17, +30 testes totais. Segurança, TypeScript, build, Docker e proteções offline PASS. Diagnóstico runner 156955629234 e recuperação isolada 156955629792 PASS. R7 opcional skipped. R004 prévio preservado sem reexecução manual.
- Aprovação automatizada não substitui homologação externa institucional; NO_GO externo mantido, sem deploy. Próxima frente: concorrência de busca/seleção/confirmação no painel web.
