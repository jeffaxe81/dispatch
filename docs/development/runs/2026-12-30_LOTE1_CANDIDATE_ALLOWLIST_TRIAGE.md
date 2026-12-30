# Lote 1 — Triagem e allowlist da candidata `release/lote1-candidate` (30/12/2026)

## Contexto e baselines preservados

- Base `main` preservada (sem merge, sem alteração): `ce9ca9d705e424c2a6b791b35a5b1c2e84e0113a` (inclui PR #322/#324 posse individual `incident_assignments.claimed_by_user_id` / `0038_assignment_claim_ownership` e PR #328 timeout GPS `#266`).
- Branch `integration/master-30-frentes` preservada (sem reescrita): `4fa8bd8d28595ecd03862083cd237dfc2582b63f`.
- Commit inicial de importação bruta na candidata: `6470dc4a6dacf6cff1542adc5ca1267842ad2436` (140 arquivos do intervalo `f16e2dc..4fa8bd8`).
- Política cumprida: avanço linear sem reescrita de histórico (sem force-push), sem merge na `main`, sem deploy e sem alteração de migrations já publicadas. **STATUS GLOBAL: NO_GO.**

## Resultado da auditoria dos 140 arquivos

### 1. Incluídos no recorte limpo (Tranche A — 69 arquivos do recorte + este registro = 70 arquivos vs `main`)

- **F07 Segurança, scanners independentes e hardening Semgrep/Checkov/Docker (35 arquivos)**:
  - Scanners isolados e pinados por digest: `.github/workflows/v1-security-scanners.yml`, `scripts/security/v1-scanners.py`, `scripts/security/v1-scanners-test.py`, `server/v1SecurityScannersConfig.test.ts`.
  - Validação determinística de padrões de formulário (`#297`): `shared/formPatternSafety.ts`, `shared/formPatternSafety.test.ts`, `shared/forms.ts`, `server/forms/formSchema.test.ts`, `server/forms/formsRouter.ts`.
  - Leituras literais de recovery e CLI endurecido: `server/recovery/cli.ts`, `server/recovery/databaseAdapter.ts`, `server/recovery/readQueries.ts`, `server/recovery/readQueries.test.ts`.
  - Proteção de protótipo e colisão de prefixo em `server/tenantAwareAppRouter.ts` (**aplicada cirurgicamente sobre a `main`**, preservando `assertGpsRequestQuota` e sem puxar código pré-F16 ou F284).
  - Isolamento de diagnósticos visuais e credenciais de homologação externa: `scripts/visual-homologation-safety.mjs`, `scripts/visual-homologation-safety.test.mjs`, `scripts/gis-visual-homologation.mjs`, `scripts/neo-workspace-visual-homologation.mjs`, `scripts/inventory-workflow-safety.test.mjs`, `.github/workflows/inventory-external-homologation.yml`, `server/neoBrowserDiagnostics.ts`, `server/neoBrowserDiagnostics.test.ts`.
  - Auth/Docker/CI/types hardening: `client/src/_core/hooks/useAuth.ts`, `client/src/_core/hooks/useAuth.test.ts`, `server/mobileAuthContract.ts`, `Dockerfile`, `docker-compose.yml`, `server/dockerDeploymentConfig.test.ts`, `shared/types.ts`, `server/securityHardening.semgrepFindings.test.ts`, `.github/workflows/quality.yml`, `server/ciWorkflowConfig.test.ts`, `server/r004PwaPin.test.ts`, `server/ephemeralBrowserMysql.test.ts` (escopo ajustado aos 3 workflows de browser presentes na `main`), `server/v1GpsLoadGateConfig.test.ts`.
- **Credenciais efêmeras loopback MySQL 8.4 em CI (`#297 D4` — 4 workflows mesclados cirurgicamente sobre a `main`)**:
  - `.github/workflows/r004-mysql-homologation.yml`, `.github/workflows/gps-pwa-https.yml`, `.github/workflows/incident-cursor-pwa-https.yml`, `.github/workflows/tenant-pwa-https.yml`.
  - Preservados integralmente os gatilhos `pull_request`/`push` da `main`, o pin `EXPECTED_MOBILE_SHA` (PR #315) e os marcadores reais da `main`, removendo apenas `services.mysql` com senhas fixas em favor de contêiner descartável em `127.0.0.1` com senhas `openssl rand -hex 32` mascaradas (`::add-mask::`).
- **F281 Prévia somente leitura de retenção GPS (`#266` — 4 arquivos)**:
  - `.github/workflows/v1-gps-retention-mysql.yml`, `scripts/gps-retention-preview.mjs`, `scripts/gps-retention-preview.test.mjs`, `scripts/gps-retention-preview.mysql.test.mjs`.
- **F283 Laboratório isolado de carga, saturação e recuperação GPS (`#297` — 4 arquivos)**:
  - `.github/workflows/v1-gps-load-mysql.yml`, `server/f283GpsLoad.integration.test.ts`, `server/f283LoadMetrics.ts`, `server/f283LoadMetrics.test.ts`.
- **Evidências de execução F07 / F281 / F283 / triagem Lote 1 (22 arquivos em `docs/development/runs/` + este registro)**.

### 2. Excluídos por pertencerem a issues vizinhas ou pré-F16 (26 arquivos revertidos à `main` / removidos)

- **Issue `#130` (9 arquivos)**: `client/src/components/RefreshControls.tsx`, `client/src/workspace/widgetRegistry.ts`, `client/src/workspace/widgetRegistry.test.ts`, `client/src/workspace/widgets/SlaAlertsWidget.tsx`, `client/src/workspace/widgets/SlaAlertsWidget.test.tsx`, `server/workspace/workspaceAccessContext.ts`, `server/workspace/workspaceAccessContext.test.ts`, `shared/workspaceLayout.ts`, `shared/workspaceLayout.d010c.test.ts`.
- **Issue `#133` (7 arquivos)**: `client/src/workspace/widgets/SlaAlertsWidget.runtime.test.tsx`, `server/workflow/workflowSlaOperationalReadModel.ts`, `server/workflow/workflowSlaOperationalReadModel.test.ts`, `server/workflow/workflowSlaOperationalReadMySql.ts`, `server/workflow/workflowSlaOperationalReadMySql.test.ts`, `server/workflow/workflowSlaOperationalRouter.ts`, `server/workflow/workflowSlaOperationalRouter.test.ts`.
- **Issue `#259` (5 arquivos)**: `docs/quality/REFINEMENT_100_2026-11-07.md`, `server/refinementBacklog.test.ts`, `server/dbUnavailableWriteGate.test.ts`, `docs/development/runs/2026-12-28_P0_RECONCILIATION_259.md`, `docs/development/runs/2026-12-28_FINALIZACAO_V1_17_ISSUES.md`.
- **Issues `#240` e `#253` (4 arquivos)**: `docs/SECURITY_PERSISTENT_JWT_SESSIONS_PREPRODUCTION.md`, `docs/development/runs/2026-12-28_1805_UTC_ISSUE_240_LOOKUP_PURGE.md`, `docs/development/runs/2026-12-28_CICLO1_240.md`, `docs/development/runs/2026-12-28_CICLO1_253.md`.
- **Pré-F16 ausente na `main` (1 arquivo)**: `.github/workflows/manual316-captures.yml`.
- **Trackers globais preservados na versão da `main` (6 arquivos)**: `docs/development/BACKLOG.md`, `HANDOFF.md`, `RELEASE-CHECKLIST.md`, `STATUS.md`, `TEST-MATRIX.md`, `TRACEABILITY.md` (carregavam 75 commits pré-F16 e registros de `#130/#133/#240/#253/#259`/F284).

### 3. Diferidos para a Tranche B — divergência de posse e F284 (25 arquivos de código/teste/schema + 14 registros de execução)

- `drizzle/schema.ts`, `drizzle/meta/_journal.json`, `drizzle/0040_incident_transition_command_receipts.sql`
- `server/dbLegacy.ts`, `server/routers.ts`, `server/r004SessionRevocation.integration.test.ts`
- `server/incidentDurableSession.{ts,test.ts}`, `server/incidentTransitionCommand.{ts,test.ts}`, `server/incidentTransitionDurableProcedure.{ts,test.ts}`
- `server/forms/incidentClosureFormGate.test.ts`, `server/incidentTransitionConcurrency.test.ts`
- `server/gpsIncidentAuthorization.test.ts`, `server/gpsRequestQuotaRollback.test.ts`
- `scripts/security/android-central-loopback-fixture.ts`, `scripts/security/mobile-homologation-http-smoke.ts`
- `client/src/lib/durableTransitionQueue.{ts,test.ts}`, `client/src/lib/dispatchSensitiveStorage.{ts,test.ts}`
- `docs/TRPC_CONTRACT_COVERAGE.md`, `scripts/generate-trpc-coverage.mjs`, `server/trpcCoverageGenerator.test.ts`
- 14 relatórios F284/posse/par Android em `docs/development/runs/`.
- **Motivo objetivo do bloqueio**: a `main` usa `incident_assignments.claimed_by_user_id` (`0038_assignment_claim_ownership`, PR #322/#324), enquanto a integração usa `incidents.responsible_agent_id` e `ownership_claim_required` (`0038`/`0039`). A importação bruta anterior (`6470dc4`) sobrescrevia `0038_assignment_claim_ownership` e `claimedByUserId`. Conforme registrado em `2026-12-30_LOTE1_297_CENTRAL_RECONCILIACAO_GPS.md`, essa frente exige contrato explícito de reconciliação de dados de posse e prova de upgrade sintético antes de incorporação.

## Validação local do recorte limpo

- `python3 -m unittest -v scripts/security/v1-scanners-test.py`: **PASS**.
- `node --test scripts/inventory-external-preflight.test.mjs scripts/inventory-workflow-safety.test.mjs scripts/visual-homologation-safety.test.mjs scripts/gps-retention-preview.test.mjs scripts/quality/phase-handoff-audit.nodecheck.mjs`: **33/33 PASS**.
- `node scripts/quality/phase-handoff-audit.mjs`: **PASS** (`manifest_valid: true`, `decision: NO_GO`).
- `pnpm security:check`: **PASS**.
- `pnpm check` (TypeScript): **PASS**.
- `pnpm test` (Vitest): **454 arquivos / 5.132 testes PASS**.
- `pnpm readiness:dispatch`: **PASS** (`decision: NO_GO`, `production_approved: false`).
- `pnpm build` (`vite build` + `esbuild`): **PASS**.

## Próximo gate

- Publicar o commit limpo em `release/lote1-candidate`, abrir PR **draft** contra `main` e confirmar os workflows de GitHub Actions no SHA exato (`Qualidade`, `R004 MySQL isolated homologation`, `GPS PWA HTTPS`, `Incident cursor PWA HTTPS`, `Tenant PWA HTTPS`).
- Sem merge na `main`, sem deploy e mantendo **GLOBAL NO_GO** até homologação independente, institucional, física e operacional.
