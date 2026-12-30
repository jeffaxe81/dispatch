# Ciclo de finalização V1.0 — 17 issues abertas (2026-12-28)

Branch exclusiva: `integration/master-30-frentes`. Nenhum merge, deploy, grant, migration produtiva, tag ou release. Status global: **NO_GO** até aceite institucional, físico e operacional independente.

## Triagem das issues abertas

| Issue | Classificação | Situação nesta rodada |
|---|---|---|
| #297 | Master — scanners | Aberta. Qualidade verde; scanners FAIL com apenas achados já decididos (D3 CKV_GHA_7, D4 Gitleaks histórico, Semgrep 3 e CKV_DOCKER_7 residual). |
| #266 | Homologação externa (retenção/LGPD) | Aberta. Sequência/replay/isolamento já comprovados. |
| #198 | Aguardando CI | `audit-mysql-homologation.yml` disparado no SHA `ecaebcb8` — run 52378794989 SUCCESS (10/10). |
| #130 | Falha técnica | Corrigida em `a8c4d285`. |
| #133 | Falha técnica | Corrigida em `decb2b3c`. |
| #192 | Homologação externa | Aberta (REAL-01/02/03, 0 de 3). |
| #97 | Homologação externa | Aberta (environment `homologation` não configurado). |
| #259 | Inventário documental | Reconciliado em `ecaebcb8` (11 integrados / 89 pendentes). Issue permanece aberta como programa de 100 IDs. |
| #195 | Roadmap | Aberta. |
| #123 | Roadmap | Aberta. |
| #254 | Evolução futura (API REST pública) | Aberta. |
| #89 | Homologação externa | Aberta. |
| #88 | Homologação externa | Aberta. |
| #55 | Duplicada/obsoleta (substituída por D-012J J15–J25) | Aberta; fechamento exige autorização do dono. |
| #43 | Bloqueada por autorização (tag/Release `v2.16.0`) | Aberta. |
| #23 | Homologação externa (SSO NEO) | Aberta. |
| #273 | Roadmap futuro (gateway de IA) | Aberta; não bloqueia V1.0. |

## Correções

**#130** — `slaAlertsSettingsSchema` canônico (limit 1..100, default 50; eventKinds, deliveryStatuses, taskId/assigneeUserId; `riskMinutes` legado aceito e descartado). Widget e controle de acesso exigem `workflow_tasks.view`; `SlaAlertsWidget` segue o intervalo compartilhado de atualização e expõe atualização manual.

**#133** — Read model expõe `leaseExpiresAtMs`/`nextAttemptAtMs` e `snapshot()` validado com `generatedAt`. O store MySQL agrega em SQL (SUM/CASE, UNIX_TIMESTAMP, sem LIMIT) os 7 contadores e o maior atraso; projeções SQL brutas receberam alias explícito. Router `workflowSlaOperational.snapshot` com `workflow_tasks.view`, tenant e usuário ativo. Defeito encontrado pela própria validação: sem alias, o driver não mapearia as colunas agregadas.

**#259** — Inventário atualizado para 11 integrados (R001–R004, R009, R011, R013, R014, R021, R055, R056) e 89 pendentes, com tabela de evidência; `server/refinementBacklog.test.ts` fixa o conjunto exato.

## Commits

- `a8c4d285` fix(workspace) #130
- `decb2b3c` feat(workflow) #133
- `ecaebcb8` docs(quality) #259

## Testes

- Local: `tsc --noEmit` OK; `server/workflow client/src/workspace shared server/workspace` 482/482; refinamento/GPS 18/18.
- CI no `ecaebcb8`:
  - Qualidade 52378796887 SUCCESS — 5.171/5.171 (458 arquivos)
  - SLA MySQL 52378796867 SUCCESS — 12/12
  - Outbox MySQL 52378797418 SUCCESS — 27/27
  - Tenant audit MySQL 52378794989 SUCCESS — 10/10
  - Scanners 52378797178 FAILURE — Semgrep 3, Gitleaks 11, Checkov 14 security (mesmos achados já decididos/pendentes; nenhum novo)
