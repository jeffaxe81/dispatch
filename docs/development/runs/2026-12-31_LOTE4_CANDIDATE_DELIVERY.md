# Lote 4 — entrega limpa de #259 (R019–R020, R025–R028, R030, R072–R080) e #254 Trilhas V2/V3 — 31/12/2026

## Contexto e baselines preservados

- Base `main` preservada (sem merge, sem alteração): `d321dd7579dbbd5768825314ce48a4331e7ff4da` (Lote 3 PR #333 mesclado com 5/5 workflows funcionais pós-merge `SUCCESS`).
- Branch isolada desta entrega: `release/lote4-candidate`.
- Política cumprida: avanço linear sem reescrita de histórico, sem novas migrations ou alteração de migrations publicadas, sem supressão de regras F07, sem ativação automática das trilhas REST v1/v2, sem merge na `main`, sem deploy e mantendo **STATUS GLOBAL: NO_GO**.

## Escopo incluído no Lote 4

1. **Promoção auditada dos 9 itens do Lote 3 em `docs/quality/REFINEMENT_100_2026-11-07.md`**:
   - `R005–R008`, `R010`, `R015–R018` promovidos para `INTEGRADO / CI VALIDADA` após `Qualidade` `52942007837` e `R004 MySQL` `52942007822` `SUCCESS` na `main` `d321dd7` (total: **34 integrados / 12 codificados sob validação CI / 54 pendentes**).
2. **Bloco Multi-tenant e Sessões (`R019`, `R020`, `R025–R028`, `R030`)**:
   - **R019**: `listDashboardSavedFiltersForTenant` e `deleteDashboardFilterForTenant` em `server/tenantOperational.ts`, conectados em `reports.savedFilters.list` e `delete` em `server/tenantAwareAppRouter.ts`.
   - **R020**: `clearTenantScopedBrowserCaches` em `client/src/lib/dispatchSensitiveStorage.ts` e limpeza + `utils.invalidate()` na troca de empresa em `client/src/components/TenantBoundaryShell.tsx`.
   - **R025/R028**: serialização de registro de sessão e troca de papel sob o mesmo lock de `users`, e exportação de `MAX_FAILED_LOGIN_ATTEMPTS`, `LOGIN_LOCKOUT_MS` e `isLoginTemporarilyLocked` em `server/localAuth.ts`.
   - **R026/R027**: estado `logoutRemoteFailed` (bloqueio fail-closed da UI quando falha a revogação remota) e sincronização de revogação entre abas via evento `storage` (`AUTH_SESSION_REVOCATION_STORAGE_KEY`) em `client/src/_core/hooks/useAuth.ts`.
   - **R030**: redator central de segredos `shared/logRedaction.ts` aplicado em logs de servidor (`server/_core/index.ts`) e webhooks.
3. **Issue `#254` Trilhas V2/V3 e Integrações (`R072`, `R073`, `R076`, `R077`, `R080`)**:
   - **R072**: autenticação Bearer escopada própria (`server/publicRestV1Auth.ts`, emissor `axe-dispatch-public-rest`, audiência `axe-dispatch-public-v1`, escopos `openapi.read`, `incidents.read`, `field.read`, `field.transition`, revogação por `jti`, bloqueio de divergência de `x-organization-id`).
   - **#254 V2**: `POST /api/v1/field/assignments/:incidentId/actions` em `server/publicRestV1Router.ts`, opt-in duplo (`AXE_PUBLIC_REST_V1_ENABLED=true` + `AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED=true`, ambos `false` por padrão e bloqueados em produção em `server/_core/env.ts`), exigindo `Idempotency-Key`, `expectedStatus`, `expectedRevision`, `nextStatus`, `note`, reconciliação idempotente e `409 IDEMPOTENCY_KEY_CONFLICT` em divergência de payload.
   - **R073**: gate `assertOpenApiV1BackwardCompatible` em `server/publicRestV1OpenApi.ts` e suporte opt-in à trilha V2 no OpenAPI 3.1.0.
   - **#254 V3 + R076/R077**: `server/publicRestV3WebhookSecurity.ts` (assinatura/verificação HMAC-SHA256 em tempo constante `timingSafeEqual`, janela antirreplay, deduplicação por `deliveryId`, backoff controlado de retentativas e logs sanitizados sem segredos).
   - **R080**: documentação de contrato cliente em `docs/api/PUBLIC_REST_V1_V3_CONTRACT.md` sem segredos reais.
4. **F07**:
   - Ref exato `release/lote4-candidate` incluído em `.github/workflows/v1-security-scanners.yml` e `server/v1SecurityScannersConfig.test.ts`, mantendo regras, imagens pinadas e resultados brutos intactos.

## Próximo gate

- Publicar `release/lote4-candidate` e abrir PR **draft** para execução integral da CI remota (`Qualidade`, `F07`, `R004 MySQL`, `SLA MySQL`, `Integration outbox MySQL`, `Tenant audit MySQL`, `PWA HTTPS`, `GIS`, `NEO`).
- Sem merge na `main`, sem deploy, sem ativação automática das trilhas REST. **GLOBAL NO_GO PRODUTIVO.**
