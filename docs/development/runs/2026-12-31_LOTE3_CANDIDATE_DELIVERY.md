# Lote 3 — entrega limpa de remanescentes da integração, refinamentos P1 (#259) e API REST v1 / OpenAPI (#254) — 31/12/2026

## Contexto e baselines preservados

- Base `main` preservada (sem merge, sem alteração): `a147e976477225bcaa8d185b8fc300caddfce72e`.
- Base Lote 2 (`release/lote2-candidate`, PR #331): `c242e2424667c0da366b43479ae8bff454a4ea84`.
- Branch isolada desta entrega: `release/lote3-candidate`.
- Política cumprida: avanço linear sem reescrita de histórico, sem novas migrations ou alteração de migrations publicadas, sem supressão de regras F07, sem merge na `main`, sem deploy e mantendo **STATUS GLOBAL: NO_GO**.

## Escopo incluído no Lote 3 Central

1. **Remanescentes da `integration/master-30-frentes` (24 arquivos)**:
   - **Manual operacional (`#316`)**: `docs/manual-operacional/*`, `client/src/pages/ManualsHelpPage.{tsx,test.tsx}`, `.github/workflows/manual316-captures.yml`, `server/manual316Screens.integration.test.ts` e atualização de `server/ephemeralBrowserMysql.test.ts`.
   - **Transições pendentes e ciclo de vida GPS do agente**: `client/src/lib/agentPendingTransitions.{ts,test.ts}`, `client/src/components/AgentPendingTransitions.{tsx,test.tsx}`, `client/src/hooks/useAgentLocation.{ts,lifecycle.test.ts}` e reconciliação de `client/src/pages/AgentPage.{tsx,test.tsx}` (preservando posse da Tranche B e revisão monotônica `#326`).
   - **Gates MySQL de domínio**: `.github/workflows/v1-sla-mysql.yml`, `.github/workflows/v1-integration-outbox-mysql.yml`, `workflow_call: {}` em `sla-mysql-homologation.yml` e `integration-outbox-mysql-homologation.yml`, e `server/v1DomainMysqlGateConfig.test.ts`.
2. **Issue `#259` — Bloco P1 (`R005–R008`, `R010`, `R015–R018`)**:
   - **R005**: matriz canônica de menor privilégio por recurso em `shared/leastPrivilegeMatrix.ts` (100% das permissões de perfis QA e rotas mapeadas).
   - **R006**: constante `HOMOLOGATION_MAX_VALIDITY_MS` (14 dias) validada na concessão e na reativação (`14d + 1ms` rejeitado).
   - **R007**: `isBlockedAdminForHomologation` aplicado na concessão e na reativação em `server/dbLegacy.ts`, bloqueando admin de base, owner, `administrador` operacional e portadores ativos de `super_administrador`/`administrador`.
   - **R008**: normalização `trim().toLowerCase()` em `isReservedHomologationCode` e `createAccessRole`, além de bloqueio do prefixo reservado `homolog_` em `createAccessPermission`.
   - **R010**: `server/rbacGrantAudit.ts` garantindo auditoria sanitizada com ator, alvo, papel (`roleId`/`roleCode`), organização/unidade/equipe, expiração e revogação sem credenciais em `assignUserRoleInternal` e `setUserRoleAssignmentActiveInternal`.
   - **R015–R018**: propagação do `tenantId` ativo para `resolveAuthorizedTeamFilter` em `reports.overview`, `reports.export` e `incidents.export`; registro de `tenantId` em `auditOperationalReportExport`; validação de `assertTeamTenant` + `assertTeamScope` em `vehicles.create` quando `teamId` é informado.
   - Matriz `docs/quality/REFINEMENT_100_2026-11-07.md` e `server/refinementBacklog.test.ts` atualizadas honestamente para **9 itens em `CODIFICADO / CI PENDENTE`**, preservando 25 `INTEGRADO / CI VALIDADA` e 66 `PENDENTE`.
   - Suíte dedicada `server/refinementP1Lote3.test.ts` (10 testes positivos e negativos).
3. **Issue `#254` — API REST pública v1 (somente leitura, opt-in) e OpenAPI 3.1.0 versionado**:
   - `server/publicRestV1OpenApi.ts`: documento OpenAPI 3.1.0 (`1.0.0-draft`, `x-auto-activation: false`, `x-release-status: NO_GO`), compatível com `parseOpenapiDocument`, sem segredos.
   - `server/publicRestV1Router.ts`: roteador Express `/api/v1` (`GET /api/v1/openapi.json`, `GET /api/v1/incidents`, `GET /api/v1/incidents/:incidentId`, `GET /api/v1/field/assignments`) **desabilitado por padrão** (`AXE_PUBLIC_REST_V1_ENABLED !== "true"` → `404 PUBLIC_REST_V1_DISABLED`), bloqueio explícito em produção em `server/_core/env.ts`, recusa de origens cross-site (`403`, sem CORS aberto), somente leitura (`405`), rate limit com `Retry-After` (`429`), autenticação (`401`), RBAC/tenant/equipe (`403`/`404`), `snapshotVersion` e auditoria sanitizada sem PII.
   - Montado em `server/_core/index.ts` atrás da flag `ENV.publicRestV1Enabled` (padrão `false`).
   - Suíte dedicada `server/publicRestV1.test.ts` (7 testes cobrindo contrato OpenAPI, fail-closed, produção, CORS, 401/403/404/405/422/429, paginação/snapshot e campo).
4. **F07 — Cobertura exata da branch candidata**:
   - `.github/workflows/v1-security-scanners.yml` e `server/v1SecurityScannersConfig.test.ts`: inclusão do ref exato `release/lote3-candidate` mantendo todas as regras, imagens pinadas e resultados brutos.

## Validação local na VM remota

- `pnpm check` (`tsc --noEmit`): **PASS**
- `pnpm security:check`: **PASS** (43 migrações, 22 correções/invariantes preservadas)
- `pnpm test` (Vitest): **469 arquivos / 5.304 testes PASS** (após preservação do literal de revogação verificado em `tenFrontSecurityRegression.test.ts`)
- `pnpm build`: **PASS**
- `python3 -B scripts/security/v1-scanners-test.py`: **6/6 PASS**

## Próximo gate

- Publicar `release/lote3-candidate` e abrir PR **draft** para execução completa da CI remota (`Qualidade`, `F07`, `SLA MySQL`, `Integration outbox MySQL`, `R004 MySQL`, `Tenant audit MySQL`, `PWA HTTPS`, `GIS`, `NEO`).
- Sem merge na `main`, sem deploy, sem ativação automática da API REST pública v1. **GLOBAL NO_GO PRODUTIVO.**
