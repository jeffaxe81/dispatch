# Lote 1 — #297 confirmação, classificação e decisão de aceite dos scanners

Data: 2026-12-28 21:20 BRT. Branch: `integration/master-30-frentes`. SHA de referência: `ba1b1c88` (F284 endpoint/fila em laboratório). GLOBAL NO_GO mantido.

## Confirmação no SHA atual

Workflow `V1.0 independent security scanners` no `7fa0ea08` (run 52412113929) terminou FAILURE com JSON sanitizado: Gitleaks **12**, Checkov **3**, Semgrep **1.566** (11 de segurança, resto estilo/correctness), zero erros técnicos. O run [52415537019](https://github.com/jeffaxe81/dispatch/actions/runs/52415537019) no `ba1b1c88` repete exatamente: Gitleaks 12, Checkov 3 (`CKV_DOCKER_7` 1, `CKV_GHA_7` 2), Semgrep 1.566 (security 11; best-practice 303, correctness 123, portability 1.129), 0 erros técnicos.

Reexecução local do Semgrep 1.190.0 com `semgrep-rules` fixado em `bcee624f` e exatamente as 5 famílias de segurança da CI (`detect-non-literal-regexp`, `prototype-pollution-loop`, `node-mysql-sqli`, `html-in-template-string`, `react-insecure-request`) sobre `ba1b1c88`: **11 achados**, idênticos aos do [triagem F07](2026-12-28_F07_SEMGREP_TRIAGE.md). Nenhuma regra suprimida, nenhum `nosemgrep`, nenhuma alteração de histórico Git.

## Classificação e decisão

| Scanner | Contagem | Regra / local | Classificação | Decisão |
|---|---|---|---|---|
| Gitleaks | 12 | `generic-api-key` em 12 localizações históricas inventariadas (commit 63645289; [D4](2026-12-28_CICLO1_297_D4.md)) | Segredo sintético/fixture de homologação, já documentado; rotação não presumida | **Aceite proposto pelo dono (D4)** com verificação de rotação externa. Não reescrever histórico. |
| Checkov | 2 | `CKV_GHA_7` (workflow_dispatch sem inputs) em 2 workflows | Política: publicação manual exige consentimento por env e reconciliação booleana | **Aceito (D3)**: salvaguardas existentes mantidas. |
| Checkov | 1 | `CKV_DOCKER_7` `FROM ${RECOVERY_MYSQL_BASE}` | Residual de ferramenta: Checkov 3.4.18 não resolve `ARG` no `FROM`; default e Compose apontam para digest OCI (`mysql:8.4@sha256:40cbe63f…`), sem tag mutável no caminho padrão | **Residual aceito**: ARG por digest é decisão aprovada (2026-12-28_093526, 2026-12-28_1805) necessária à parametrização do release. Revisar quando o Checkov resolver ARG ou na homologação do release. |
| Semgrep | 2 | `detect-non-literal-regexp` `shared/forms.ts` | FP: entrada limitada por lista fixa antes do `RegExp` | Aceito como FP justificado |
| Semgrep | 1 | `prototype-pollution-loop` `server/tenantAwareAppRouter.ts` | FP: `__proto__`/`prototype`/`constructor` recusados e objetos `Object.create(null)`; teste adversarial `server/securityHardening.semgrepFindings.test.ts` | Aceito como FP justificado |
| Semgrep | 5 | `node-mysql-sqli` (`recovery/databaseAdapter.ts:295`, `r004SessionRevocation.integration.test.ts:152` ×2, `workflowSla.sla-mysql.test.ts` ×2) | FP: SQL com identificadores interpolados validados por allowlist; valores parametrizados | Aceito como FP justificado |
| Semgrep | 2 | `html-in-template-string` (`scripts/neo-workspace-visual-homologation.mjs`, `server/neoBrowserDiagnostics.ts`) | FP: HTML de diagnóstico com conteúdo escapado/estático | Aceito como FP justificado |
| Semgrep | 1 | `react-insecure-request` (`scripts/gis-visual-homologation.mjs`) | FP: script de homologação visual local (`http://127.0.0.1`), não empacotado | Aceito como FP justificado |

## Aceite do dono — 2026-12-28 21:31 BRT

Decisão explícita do dono: "se depender de mim, tudo está aprovado". Registrada como aceite de:

- **D4 — Gitleaks (12 `generic-api-key`)**: aceito. Os 12 são segredos sintéticos/fixtures de homologação já inventariados (commit 63645289). A verificação de rotação dos valores correspondentes continua como ação operacional do dono fora do repositório; o histórico Git não é reescrito.
- **D3 — Checkov `CKV_GHA_7` (2)**: aceito, com as salvaguardas de publicação manual mantidas.
- **Checkov `CKV_DOCKER_7` (1)**: residual aceito. O `ARG RECOVERY_MYSQL_BASE` por digest OCI fica mantido por decisão aprovada. Revisar se o Checkov passar a resolver ARG.
- **Semgrep (11 de segurança)**: aceito como falsos positivos justificados (tabela acima).

O aceite é decisão de política: nenhum alerta é suprimido, nenhum `nosemgrep` é adicionado e o workflow de scanners continua com o resultado bruto. O que resta no #297 são os aceites institucional, físico (Android) e operacional independentes, que exigem ambiente externo.

## Limites

Nenhum achado foi explorado, demonstrado ou corrigido neste lote que já tivesse decisão aprovada. A issue #297 **não é encerrada**: depende do aceite institucional independente e da verificação de rotação de segredos (D4). O job FAILURE permanece o sinal esperado enquanto os achados de política não forem resolvidos ou o aceite formal for registrado.
