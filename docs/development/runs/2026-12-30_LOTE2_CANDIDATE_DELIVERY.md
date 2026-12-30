# Lote 2 — entrega limpa de #130, #133, #259, #240/#253 e #326 (30/12/2026)

## Contexto e baselines preservados

- Base `main` preservada (sem merge, sem alteração): `ce9ca9d705e424c2a6b791b35a5b1c2e84e0113a`.
- Base Lote 1 Tranche A (`release/lote1-candidate`, PR #329): `2b633d1e`.
- Base Lote 1 Tranche B (`release/lote1-tranche-b-candidate`, PR #330): `7936c764`.
- Branch isolada desta entrega: `release/lote2-candidate`.
- Política cumprida: avanço linear sem reescrita de histórico, sem novas migrations ou alteração de migrations publicadas, sem merge na `main`, sem deploy e mantendo **STATUS GLOBAL: NO_GO**.

## Escopo incluído no Lote 2 (32 arquivos + este registro)

- **Issue `#130` (9 arquivos — alertas SLA no workspace e atualização compartilhada)**:
  - `shared/workspaceLayout.ts`, `shared/workspaceLayout.d010c.test.ts`: schema canônico `slaAlertsSettingsSchema` (limit 1..100, default 50, `eventKinds`, `deliveryStatuses`, `taskId`, `assigneeUserId`, descarte seguro de `riskMinutes` legado).
  - `client/src/workspace/widgetRegistry.ts`, `widgetRegistry.test.ts`, `server/workspace/workspaceAccessContext.ts`, `workspaceAccessContext.test.ts`: exigência de `workflow_tasks.view`.
  - `client/src/workspace/widgets/SlaAlertsWidget.tsx`, `SlaAlertsWidget.test.tsx`, `client/src/components/RefreshControls.tsx`: intervalo compartilhado e botão de atualização manual.
- **Issue `#133` (7 arquivos — read model operacional SLA e snapshot em MySQL)**:
  - `server/workflow/workflowSlaOperationalReadModel.{ts,test.ts}`: `leaseExpiresAtMs`, `nextAttemptAtMs` e `snapshot()` com `generatedAt`.
  - `server/workflow/workflowSlaOperationalReadMySql.{ts,test.ts}`: agregações SQL com aliases explícitos (7 contadores + maior atraso).
  - `server/workflow/workflowSlaOperationalRouter.{ts,test.ts}` e `client/src/workspace/widgets/SlaAlertsWidget.runtime.test.tsx`: procedimento `workflowSlaOperational.snapshot` com `workflow_tasks.view`, tenant e usuário ativo.
- **Issue `#259` (5 arquivos — inventário de 100 refinamentos e gate R081 de indisponibilidade de MySQL)**:
  - `docs/quality/REFINEMENT_100_2026-11-07.md`, `server/refinementBacklog.test.ts`, `server/dbUnavailableWriteGate.test.ts`, `docs/development/runs/2026-12-28_P0_RECONCILIATION_259.md`, `docs/development/runs/2026-12-28_FINALIZACAO_V1_17_ISSUES.md`.
- **Issues `#240` e `#253` (4 arquivos — documentação de sessões persistentes JWT e ciclos #240/#253)**:
  - `docs/SECURITY_PERSISTENT_JWT_SESSIONS_PREPRODUCTION.md`, `docs/development/runs/2026-12-28_1805_UTC_ISSUE_240_LOOKUP_PURGE.md`, `docs/development/runs/2026-12-28_CICLO1_240.md`, `docs/development/runs/2026-12-28_CICLO1_253.md`.
- **Issue `#326` (7 arquivos reconciliados sobre Tranche B — revisão monotônica offline / proteção ABA)**:
  - `client/src/lib/agentOffline.{ts,test.ts}`, `client/src/lib/agentOfflineReconcile.{ts,test.ts}`, `client/src/components/AgentOfflinePanel.{tsx,test.tsx}` e propagação de `incident.statusRevision` em `client/src/pages/AgentPage.tsx` (preservando integralmente os controles de posse da Tranche B).

## Validação local na VM remota
- `pnpm check` (TypeScript): **PASS**
- `pnpm security:check`: **PASS**
- `pnpm test` (Vitest): **463 arquivos / 5.239 testes PASS**
- `pnpm build`: **PASS**

## Próximo gate
- Executar todos os workflows de CI remota no PR **draft** (`Qualidade`, `SLA MySQL`, `Integration outbox MySQL`, `R004 MySQL`, `Tenant audit MySQL`, `PWA HTTPS`, `GIS`, `NEO`).
- Sem merge na `main`, sem deploy, mantendo **GLOBAL NO_GO** até homologação independente, institucional, física e operacional.
