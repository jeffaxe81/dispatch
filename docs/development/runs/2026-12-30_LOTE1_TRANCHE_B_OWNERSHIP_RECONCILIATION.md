# Lote 1 — Tranche B: reconciliação de posse, trava GPS e laboratório F284 (30/12/2026)

## Contexto e baselines preservados

- Base `main` preservada (sem merge, sem alteração): `ce9ca9d705e424c2a6b791b35a5b1c2e84e0113a`.
- Base Tranche A (`release/lote1-candidate`, PR #329 draft) preservada sem alteração: `2b633d1e`.
- Branch isolada desta entrega: `release/lote1-tranche-b-candidate`.
- Política cumprida: avanço linear sem reescrita de histórico, sem alterar a migration publicada `0038_assignment_claim_ownership.sql`, sem merge na `main`, sem deploy e mantendo **STATUS GLOBAL: NO_GO**.

## Contrato de reconciliação de posse implementado

### 1. Migrações aditivas (`0039`–`0042`, preservando `0000`–`0038` imutável)
- `drizzle/0039_incident_responsible_agent.sql`: adiciona `incidents.responsible_agent_id` (`FK -> users.id ON DELETE RESTRICT`).
- `drizzle/0040_incident_explicit_ownership.sql`: adiciona `incidents.ownership_claim_required` (`boolean NOT NULL DEFAULT false`).
- `drizzle/0041_incident_transition_command_receipts.sql`: cria `incident_transition_command_receipts` (laboratório F284).
- `drizzle/0042_reconcile_assignment_claim_ownership.sql`: reconciliação SQL determinística e fail-closed de `incident_assignments.claimed_by_user_id` para `incidents.responsible_agent_id` e `incidents.ownership_claim_required`:
  - Ocorrências ativas (`aceita`, `em_atendimento`, `pausada`) com atribuição mais recente única em `assignment_status = 'aceita'` e `claimed_by_user_id` válido recebem `responsible_agent_id = claimed_by_user_id` e `ownership_claim_required = false`.
  - Ocorrências ativas sem atribuição, com atribuição mais recente cancelada/revogada, `claimed_by_user_id IS NULL` ou múltiplas atribuições `aceita` (ambíguas) permanecem com `responsible_agent_id = NULL` e recebem `ownership_claim_required = true` (sem fallback silencioso).
  - Ocorrências históricas/terminais (`concluida`, `cancelada`) e pré-aceite (`triagem`, `aguardando_despacho`, `despachada`) permanecem intactas com `incident_assignments.claimed_by_user_id` preservado para auditoria.

### 2. Coerência dupla em runtime, GPS e F284
- **`server/authorization.ts`**: adiciona `assertIncidentAgentOwnership` preservando `assertIncidentClaimOwner` (PR #322/#324).
- **`server/dbLegacy.ts`, `server/routers.ts`, `server/tenantAwareAppRouter.ts`**:
  - `assignTeamToIncident`: preserva metadados de auditoria `previousAssignment` (PR #324) e limpa `responsibleAgentId`/`ownershipClaimRequired`.
  - `respondToAssignment`: sincroniza `incident_assignments.claimed_by_user_id` e `incidents.responsible_agent_id` atomicamente.
  - `changeIncidentOwnership` (`claim` / `release` / `redistribute`): trava `users -> session -> scope -> incident -> team -> última atribuição`, exige atribuição `aceita`, sincroniza ambas as colunas e audita `incident` e `assignment`.
  - `lockIncidentTransition` / `applyIncidentTransition` / `transitionIncident` / `transitionIncidentDurableLab`: preserva aposentadoria atômica de atribuições (PR #324) e introduz o laboratório isolado F284 (`incidents.durableQueueScope`, `incidents.transitionDurable`, protegido por `isIncidentDurableLabEnabled`).
  - `recordTeamLocation`: admissão de quota pós-autorização em 2 transações com fence ABA por `statusRevision`, removendo cobrança pré-autorização nos roteadores e exigindo coerência dupla (`incidents.responsible_agent_id` + `ownership_claim_required = false` + `incident_assignments.claimed_by_user_id` da última atribuição `aceita`).
  - `addIncidentEvidence`: preserva reserva/revalidação de `assignmentId` do PR #324 somada à verificação `assertIncidentAgentOwnership`.
- **Cliente & cobertura**:
  - `client/src/pages/AgentPage.tsx` e `client/src/pages/IncidentDetailPage.tsx`: controles cirúrgicos de posse (`claim`/`release`/`redistribute` e `canOperate`) sem importar escopo de `#130` ou `#326`.
  - `client/src/lib/durableTransitionQueue.{ts,test.ts}` e `client/src/lib/dispatchSensitiveStorage.{ts,test.ts}`: fila durável F284 de laboratório e limpeza de logout.
  - `scripts/security/android-central-loopback-fixture.ts` e `scripts/security/mobile-homologation-http-smoke.ts`: fixture sincronizado com posse dupla.
  - `docs/TRPC_CONTRACT_COVERAGE.md` regenerado (129 procedimentos inventariados).

## Defeitos reais detectados e corrigidos durante a verificação
1. **Nomes reais de colunas SQL na migration `0042`**: a execução real em MySQL 8.4 identificou que `incidents` usa `incident_status` e `incident_assignments` usa `assignment_status` (não `status`), corrigido em `drizzle/0042_reconcile_assignment_claim_ownership.sql`.
2. **Coerência de `claimedByUserId` no mock e regressão GPS**: adicionada validação negativa em `server/gpsRequestQuotaRollback.test.ts` garantindo bloqueio `FORBIDDEN` sem cobrança de quota quando `claimedByUserId` está nulo ou divergente.
3. **Asserção de erro cross-tenant em R004**: alinhada a expectativa em `server/r004SessionRevocation.integration.test.ts` à resposta fail-closed de `decideGpsIncidentAuthorization`.
4. **Mocks e auditoria**: preservado o formato de auditoria `afterData` sem coordenadas em `recordTeamLocation` (`server/tenFrontSecurityRegression.test.ts`) e atualizado o mock de `incidents.changeOwnership` em `client/src/pages/AgentPage.test.tsx`.

## Evidências de validação local na VM remota
- `pnpm check` (TypeScript): **PASS**
- `pnpm security:check`: **PASS**
- `node --test scripts/release/lote1-migration-preflight.test.mjs ...`: **36/36 PASS**
- `python3 -m unittest -v scripts/security/v1-scanners-test.py`: **6/6 PASS**
- `pnpm test` (Vitest): **462 arquivos / 5.200 testes PASS**
- `pnpm readiness:dispatch`: **PASS** (`decision: NO_GO`, `production_approved: false`)
- `pnpm build`: **PASS**
- **Prova sintética de upgrade MySQL 8.4 descartável** (`scripts/release/lote1-tranche-b-upgrade.mysql.test.ts`, `0000..0038` -> S1..S7 -> `0039..0042` + reaplicação idempotente + runtime):
  - `LOTE1_TRANCHE_B_UPGRADE_RECONCILIATION_PASS`
  - `LOTE1_TRANCHE_B_F284_DURABLE_PASS`
  - `LOTE1_TRANCHE_B_OWNERSHIP_COHERENCE_PASS`
- **Suíte R004 MySQL 8.4 completa** (`server/r004SessionRevocation.integration.test.ts` em schema limpo): **38/38 PASS** com todos os marcadores (`AXD_GPS_SEQUENCE_ROLLBACK_PASS`, `AXD_GPS_DISPATCH_OWNERSHIP_PASS`, `AXD_GPS_SEQUENCE_PERSISTENT_PASS`, `AXD_GPS_ACTOR_WRITE_QUOTA_PASS`, `AXD_GPS_ACTOR_REQUEST_QUOTA_PASS`, `AXD_ASSIGNMENT_LIFECYCLE_PASS`, `AXD_INVENTORY_LOCAL_BOUNDARY_PASS`, `AXD_GPS_CLUSTER_INGRESS_PASS`).

## Próximos gates
- Publicar `release/lote1-tranche-b-candidate` no GitHub e abrir PR **draft** para execução completa da CI remota no SHA exato.
- Sem merge na `main`, sem deploy, mantendo **GLOBAL NO_GO** até homologação independente, institucional, física e operacional.
