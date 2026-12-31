# #240 — custo da consulta de revogação por requisição e política de expurgo

**Data:** 28/12/2026 (UTC) · **Branch:** `integration/master-30-frentes` · **Issue:** #240 (revogação persistente de JWT)
**Frente:** critério 9 (e confirmação do item 5 de `docs/SECURITY_PERSISTENT_JWT_SESSIONS_PREPRODUCTION.md`) · **Escopo adjacente:** mitigação do achado Checkov `CKV_DOCKER_7`

## Objetivo

Fechar a lacuna técnica remanescente do critério 9: medir a carga e a latência da consulta durável de revogação feita em cada requisição autenticada e comprovar uma política de expurgo que nunca remove revogações ainda válidas.

## Alterações

- `server/r004SessionRevocation.integration.test.ts`, novo describe `R004 #240 session registry lookup cost and purge policy` (3 testes, 167 linhas), rodando no mesmo laboratório R004 com MySQL 8.4 isolado:
  - **Leitura exata por requisição:** um proxy de contagem envolve o banco injetado (`setDbForTesting`) e conta `SELECT`s por tabela. Em 20 requisições `authenticateLocalRequest` com token válido: exatamente 1 leitura em `local_auth_sessions` e 1 em `users`. Com sessão revogada: 1 leitura no registro e **zero** em `users` (o usuário nunca é carregado). Token sem `jti` ou com assinatura inválida: zero leituras no MySQL.
  - **Latência e carga:** 200 autenticações sequenciais reais; depois 32 requisições HTTP concorrentes distribuídas em dois processos Central reais (sondas R004), todas 200 com o usuário correto, sem criar, revogar ou alterar a linha de registro; revogação por um nó passa a devolver 401 no outro. Teto generoso de laboratório: p95 da autenticação em processo ≤ 250 ms.
  - **Expurgo:** `purgeExpiredLocalAuthSessions(now)` recusa horizonte futuro e data inválida; remove apenas `expires_at < now` (sessão expirada sem revogação e expirada com revogação); preserva sessão ativa e **revogação ainda válida** (`expires_at` futuro, `revoked_at` gravado); após o expurgo, a revogação retida continua negando a sessão; só o hash SHA-256 é armazenado; nenhuma trilha de auditoria é escrita pelo expurgo.
  - Marcadores exigidos no workflow `.github/workflows/r004-mysql-homologation.yml`: `AXD_SESSION_REVOCATION_LOOKUP_PASS`, `AXD_SESSION_REVOCATION_PURGE_PASS`.
- `Dockerfile` e `docker-compose.yml`: `RECOVERY_MYSQL_BASE` passa de `mysql:8.4` (tag mutável) para `mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` (índice OCI oficial da tag consultado no Docker Hub em 28/12/2026), sem supressão. Resultado: `CKV_DOCKER_7` **continua** como residual, porque o Checkov 3.4.18 não resolve `ARG` no `FROM` (reproduzido localmente com a mesma versão sobre o Dockerfile atualizado). O ARG é mantido de propósito, conforme a decisão do relatório `2026-12-28_093526_UTC_ISSUE297_F07_FIRST_FINDINGS.md` (parametrização por digest necessária ao release); agora os dois caminhos padrão (default do ARG e default do compose) apontam para o digest revisado, eliminando a tag mutável no caminho padrão. Um override explícito do operador continua possível e deve ser sempre um digest. Regressão em `server/dockerDeploymentConfig.test.ts` (14/14 local).
- `docs/SECURITY_PERSISTENT_JWT_SESSIONS_PREPRODUCTION.md`: seção "Confirmação do item 5 — 28/12/2026".

## Evidência

- Commit do teste: `ba8a8cee`. [R004 52352844228](https://github.com/jeffaxe81/dispatch/actions/runs/52352844228) **SUCCESS**, 42/42 testes, ambos os marcadores emitidos pelo teste.
- Métricas da execução aprovada:
  - `AXD_SESSION_REVOCATION_LOOKUP_METRICS` — 200 amostras em processo: p50 0,8 ms, p95 1,0 ms, máx 2,6 ms.
  - `AXD_SESSION_REVOCATION_HTTP_LOOKUP_METRICS` — 32 requisições concorrentes em 2 processos: total 95 ms, p50 86 ms, p95 93 ms, máx 93 ms.
- [Qualidade 52352844325](https://github.com/jeffaxe81/dispatch/actions/runs/52352844325) SUCCESS no `ba8a8cee`, incluindo o job de homologação isolada da imagem de recuperação.

## Situação da #240

Os nove critérios de aceite da #240 têm evidência técnica na branch (jti/sessão em tabela MySQL compartilhada; fail-closed; logout idempotente confirmado; revogação em reset/desativação/RBAC; sem tokens em logs; recusa de JWTs legados sem `jti`; R004 com logout/replay, múltiplas instâncias, corridas, expiração, falha MySQL, revogação por usuário, renovação e 401 sem vazamento; agora o critério 9). A issue **não é encerrada** porque os critérios 5 ("conforme política aprovada") e 9 ("política de expurgo") dependem de aprovação institucional explícita, e o plano proíbe encerrar issue sem aceite integral. O expurgo é manual/operacional; nenhuma execução real foi feita.

## F07 — scanners

`CKV_DOCKER_7` mitigado no caminho padrão, residual por limitação da regra (ver acima). Permanecem, sem supressão: `CKV_GHA_7` em `quality.yml:10` e `inventory-external-homologation.yml:6` (workflow_dispatch com inputs — decisão de política), 11 achados históricos `generic-api-key` do Gitleaks (rotação/avaliação institucional; sem reescrita de histórico) e o volume Semgrep já triado. F07 continua NO-GO.

## Limites

Medições de um único laboratório descartável, não SLA nem capacidade produtiva. GLOBAL NO_GO; sem merge em `main`, sem deploy.
