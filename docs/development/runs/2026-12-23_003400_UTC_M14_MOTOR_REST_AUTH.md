# M14 — AXE Motor REST autenticado e isolado por tenant

Data: 2026-12-23 UTC (22/12 BRT). Branch autorizada Central: integration/master-30-frentes. Base Central 0ebf34b7449944fb0042fcd87d9085fa3edb4fd4, preservado 64bc758db2294716178c62eaf005dcf587ddb09e. Motor integration/v1-finalization, base 7dc18a08d226ad3710303233df42b37e52c4eeef, preservado ca2ee7c6669bad0bf830583c30ebeceffd17a710. Refs publicados sem force, árvores locais e remotas idênticas.

## Lacuna comprovada

A Central enviava x-tenant-id/x-user-id e correlação sem Authorization. O processo standalone do Motor resolve identidade somente por token opaco de serviço configurado e retorna 401 ao cliente legado. Um token válido de outro tenant também não pode iniciar escrita: validar a resposta após POST seria tarde demais.

## Correção e decisão

- Central [db57f95](https://github.com/jeffaxe81/dispatch/commit/db57f956351bb9c74685e051d093e001584b41c5): novo ASSET_INVENTORY_CLIENTS_JSON exclusivamente servidor; seleção pela organização ativa validada, token diferente por tenant, origem HTTPS ou HTTP de loopback, ausência/erro restrito ao painel. Nenhum fallback tenant, token no cliente ou identidade autoritativa por headers. Correlação validada; tratamento sanitizado de 401/403; redirecionamento continua bloqueado; retenção das validações de resposta e idempotência.
- Motor [09ad6b5](https://github.com/jeffaxe81/motor/commit/09ad6b572aa530de2e576ecf37d6edee819cb67f): resolver de contexto compartilhado pelo processo e testes; asserção opcional X-Inventory-Expected-Tenant exige uma ocorrência e igualdade à credencial autenticada. Mismatch 403 antes do acesso a dados. Headers legados continuam sem poderes de autorização; auditoria registra a conta de serviço.
- Nenhuma migration, mudança de banco, alteração Mobile, alteração de GPS/ocorrências, deploy ou merge em main. Documentação de configuração: [M14](../../operations/m14-asset-context.md), [Motor standalone](https://github.com/jeffaxe81/motor/blob/09ad6b572aa530de2e576ecf37d6edee819cb67f/docs/operations/standalone-service.md).

## Validação

- Central: `corepack pnpm exec vitest run --config vitest.config.ts server/assetInventory*.test.ts server/inventory*.test.ts`: 11/11 arquivos; 136/136 testes PASS. `corepack pnpm check`, `corepack pnpm security:check`: PASS.
- `AXE_MOTOR_CHECKOUT=../motor node --test scripts/inventory-motor-contract.test.mjs`: 1/1 teste de integração real HTTP em loopback com código compilado do Motor/Fastify, autenticação standalone efetiva, repositório em memória e tokens aleatórios efêmeros. Busca, detalhe, localização, dois tenants, leitura cruzada negada, token mapeado incorretamente rejeitado antes da mutação, concessão read-only rejeitada no POST, replay idempotente, ausência de token, auditoria de serviço e correlação. Não é homologação de duas bases reais.
- Motor: [Qualidade 51209336131](https://github.com/jeffaxe81/motor/actions/runs/51209336131) e [Reprodutibilidade 51209336129](https://github.com/jeffaxe81/motor/actions/runs/51209336129) SUCCESS. Logs: 42/42 arquivos, 113/113 testes, segurança sem vulnerabilidades conhecidas, TypeScript/build, prova standalone HTTP/PostgreSQL descartável PASS (inclui assert tenant mismatch sem vínculo). Receptor Outbox sintético, não externo.
- Central: [Qualidade 51209427421](https://github.com/jeffaxe81/dispatch/actions/runs/51209427421). A CI do candidato é separada das baselines GPS.

## Pendências/gate

Sem credenciais e endpoints institucionais. Ainda falta homologação do par em HTTPS com PostgreSQL/MySQL reais, adequar o harness M16 externo (atualmente token único para Motor e Despacho), validar configuração e autorização externas, aceite independente e destino/ACK do Outbox. Não ampliar Mobile/UX nem ativar produção. NO_GO.
