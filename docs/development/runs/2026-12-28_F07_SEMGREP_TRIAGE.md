# #297 F07 — Triagem dos sinais Semgrep de segurança (2026-12-28)

Ferramenta: Semgrep 1.190.0 com `semgrep-rules` fixado em `bcee624f7732fd29d7fea9a3256a4aa9d3a9bbe3` (mesma versão da CI). Nenhuma regra foi suprimida, nenhum `nosemgrep` foi adicionado. Reprodução local sobre o HEAD `3cdb832b` produziu os mesmos 14 sinais de segurança (`security`) que o run 52383841264. Após as correções, o run [52388575706](https://github.com/jeffaxe81/dispatch/actions/runs/52388575706) no SHA `11c3e53b` registra **11** sinais de segurança (eram 14): `js-open-redirect-from-function` e `unsafe-dynamic-method` zerados; restam 11 falsos positivos justificados abaixo. Qualidade 5.178/5.178.

O gate da CI continua falhando por achados. Este documento registra a classificação de cada um; os de correção (`best-practice`/`portability`, 1.457 sinais) continuam como residual documentado.

## Sinais corrigidos

| Regra | Local | Problema | Correção |
|---|---|---|---|
| `js-open-redirect-from-function` | `client/src/_core/hooks/useAuth.ts` | `window.location` recebia `redirectPath` sem validação | `safeRedirectPath`: aceita apenas caminho absoluto do mesmo origin; rejeita `//host`, backslash, esquema, controles e > 2.048 caracteres |
| `unsafe-dynamic-method` | `server/forms/formsRouter.ts` | `ctx.service[method]` alcançava membros herdados | lookup só de propriedade própria (`hasOwnProperty`) |
| `unsafe-dynamic-method` | `server/recovery/cli.ts` (SHA `1cba1101`) | `operations[command]` indexado por texto do argv | despacho por ternário explícito (`restore` ou `verify`) |
| `prototype-pollution-loop` | `server/tenantAwareAppRouter.ts` | cursor de roteador aninhado permitia `__proto__`/`constructor` | objetos sem protótipo e recusa de caminhos com chaves de protótipo |

Regressões em `server/securityHardening.semgrepFindings.test.ts` (6 testes) e `client/src/_core/hooks/useAuth.test.ts` (2 testes): positivos com o caso permitido; negativos com destino externo, protocol-relative, `constructor`, `__proto__` e comando inválido.

## Falsos positivos justificados

| Regra | Local | Justificativa |
|---|---|---|
| `detect-non-literal-regexp` (2) | `shared/forms.ts:36`, `:253` | `new RegExp(field.pattern)` só executa após `isSafePattern`, que rejeita quantificadores aninhados, alternação quantificada e lookarounds (ReDoS); testes em `server/forms/formSchema.test.ts:146-164`. |
| `sqli.node-mysql-sqli` (2) | `server/r004SessionRevocation.integration.test.ts:152` | Proxy de teste que só observa consultas reais do driver; não interpola entrada. |
| `sqli.node-mysql-sqli` (2) | `server/workflow/workflowSla.sla-mysql.test.ts:107` | Idem: observador de teste sobre conexão MySQL real. |
| `sqli.node-mysql-sqli` | `server/recovery/databaseAdapter.ts:295` | `sql` é string literal definida no próprio adaptador (`queryRows(connection, "SELECT ...")`); sem entrada externa. |
| `html-in-template-string` (2) | `server/neoBrowserDiagnostics.ts:79`, `scripts/neo-workspace-visual-homologation.mjs:33` | Interpola apenas `url.protocol` já validado contra `http:`/`https:` como saída sanitizada; nunca vai para HTML. |
| `react-insecure-request` | `scripts/gis-visual-homologation.mjs:33` | `fetch` contra URL constante local (`http://127.0.0.1:<porta>`) de laboratório. |
| `prototype-pollution-loop` (residual) | `server/tenantAwareAppRouter.ts` | A atribuição `cursor[part]` só ocorre após recusar `__proto__`/`prototype`/`constructor` e sobre objetos `Object.create(null)`; teste adversarial em `server/securityHardening.semgrepFindings.test.ts` confirma que `Object.prototype` não é tocado. |

## Estado

F07 permanece **NO_GO**: Gitleaks histórico (D4, rotação sem verificação), residual `CKV_DOCKER_7`, sinais de estilo Semgrep e decisão 5 pendente. Nenhuma issue é encerrada por esta triagem sem aceite do dono. GLOBAL NO_GO.
