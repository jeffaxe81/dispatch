# Issue #322 — autorização GPS por agente responsável

**Data:** 2026-12-27 UTC  
**Branch:** `integration/master-30-frentes`  
**SHA funcional:** `b0de24ec3f5d14e3dc8ffffd314cc69d7cafb895`  
**Issue:** [#322](https://github.com/jeffaxe81/dispatch/issues/322)  
**Estado preservado:** OPEN / NO_GO

## Diagnóstico e correção

A rota `teams.recordLocation` validava sessão, RBAC, tenant e pertencimento à equipe, mas não verificava a posse individual de uma ocorrência ativa aceita. A correção introduz consulta server-side a `incidents`, `incidentAssignments` e `incidentTenantScopes`, exigindo `responsibleAgentId` igual ao agente autenticado, atribuição aceita, ocorrência ativa e vínculo tenant canônico.

A autorização ocorre antes de replay, quota e persistência e é repetida após o lock da equipe. Divergência durante a captura resulta em conflito. A quota de requisições GPS passou para depois da autorização. A auditoria positiva registra `incidentId` e `assignmentId`, sem coordenadas. Não foram alterados schema, `teamLocations`, autenticação, RBAC, tenant, sequência, precisão, ordenação temporal, idempotência ou sincronização existentes.

## Evidências locais

Comandos executados:

```text
pnpm vitest run server/gpsIncidentAuthorization.test.ts server/teamLocationChronology.test.ts server/teamLocationSequence.test.ts server/teamLocationFreshness.test.ts server/teamLocationAccuracy.test.ts server/teamLocationCapture.test.ts server/teamLocationPrecision.test.ts server/r004SessionRevocation.integration.test.ts
pnpm check
pnpm build
git diff --check
```

Resultado: 7 suítes focadas e 42 testes PASS; `pnpm check` PASS; `pnpm build` PASS; `git diff --check` PASS. O teste R004 foi ampliado para verificar `incidentId` e `assignmentId` na auditoria GPS positiva. A execução local usou Node `v22.23.4`; o projeto declara Node `>=24`, portanto essa diferença permanece uma limitação até a confirmação no runner oficial.

## Workflows do SHA exato

Na consulta de 2026-12-27T18:11:13Z, os quatro workflows estavam `in_progress` e sem conclusão, portanto não são declarados como PASS:

- [Qualidade — 52150292327](https://github.com/jeffaxe81/dispatch/actions/runs/52150292327)
- [Local auth session MySQL 8.4 smoke — 52150292347](https://github.com/jeffaxe81/dispatch/actions/runs/52150292347)
- [R004 MySQL isolated homologation — 52150292348](https://github.com/jeffaxe81/dispatch/actions/runs/52150292348)
- [Incident cursor PWA HTTPS isolated homologation — 52150292358](https://github.com/jeffaxe81/dispatch/actions/runs/52150292358)

## Pendências e decisão

A homologação operacional real da restrição GPS, inclusive agente não responsável, agente antigo após redistribuição, ocorrência encerrada, tenant cruzado, sessão revogada/expirada, concorrência autorizada e retry idempotente, depende da conclusão e leitura dos workflows apropriados no SHA exato e de evidência operacional correspondente. A Issue #322 permanece OPEN/NO_GO; não houve merge, deploy, release, alteração em `main` ou fechamento da Issue.
