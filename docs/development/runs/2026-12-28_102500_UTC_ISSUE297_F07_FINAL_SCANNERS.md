# #297 F07 — fechamento técnico da rodada de scanners

## Escopo executado

Rodada limitada à correção comprovada de disponibilidade/ReDoS, regularização do diagnóstico Semgrep e classificação dos scanners independentes. Nenhum scanner foi desabilitado, nenhum achado foi suprimido e nenhum critério de aprovação foi reduzido.

Branch: `integration/master-30-frentes`  
SHA final: `dfcee8142ea81655aaf7e7012b86d0f8804cdc81`  
Main preservada: `73a63aa807c46d6805522ad0672c2fa7ac8a7f0`  
Status global: `NO_GO`

## Correções publicadas

| Commit | Correção | Evidência local |
|---|---|---|
| `d0d3382e` | Validação compartilhada de padrões de formulário com bloqueio de padrões inválidos ou com quantificadores aninhados potencialmente causadores de ReDoS. | `server/forms/formSchema.test.ts`, typecheck |
| `afa068f8` | Substituição de regex dinâmica de endpoint por literal e validação estrutural de IPv4 no contrato Mobile. | `server/mobileAuthContract.test.ts` 67/67, typecheck |
| `af6e064c` | Diagnóstico sanitizado de caminho/linha para erros Semgrep, sem mensagens ou trechos brutos. | `v1-scanners-test.py` 6/6 |
| `dfcee814` | Substituição de `export type *` por exportações nomeadas em `shared/types.ts`, corrigindo o erro de parsing do Semgrep. | typecheck, testes focados 76/76 |

## Testes locais

- Vitest focado: 76/76 aprovados.
- Suíte unitária anterior à última correção: 5.147/5.147 em 456 arquivos.
- TypeScript `tsc --noEmit`: aprovado.
- Testes Python do sanitizador: 6/6 aprovados.
- `git diff --check`: aprovado.

## CIs do SHA final

- [Qualidade — 52274510378](https://github.com/jeffaxe81/dispatch/actions/runs/52274510378): `SUCCESS`.
- [Outbox MySQL — 52274510375](https://github.com/jeffaxe81/dispatch/actions/runs/52274510375): `SUCCESS`.
- [SLA/Notificações MySQL — 52274510457](https://github.com/jeffaxe81/dispatch/actions/runs/52274510457): `SUCCESS`.
- [Scanners independentes — 52274510427](https://github.com/jeffaxe81/dispatch/actions/runs/52274510427): execução concluída sem erro técnico, mas `FAILURE` por achados.

## Resultado sanitizado dos scanners

| Scanner | Estado | Achados | Erros técnicos | Cobertura | Classificação |
|---|---:|---:|---:|---:|---|
| Gitleaks | FINDINGS | 11 | 0 | — | Achados históricos `generic-api-key`; requer revisão de histórico/rotação conforme política institucional. |
| Semgrep | FINDINGS | 1.568 | 0 | 1.456 arquivos | Sinais mistos; os dois `detect-redos` foram eliminados. Restam regras de segurança, qualidade, portabilidade e boas práticas para triagem individual. |
| Checkov | FINDINGS | 3 | 0 | 1.329 verificações | `CKV_DOCKER_7` no `Dockerfile` e dois `CKV_GHA_7` em workflows; pendências de política, sem supressão. |

O erro Semgrep código `3` observado anteriormente foi corrigido: era causado pela sintaxe `export type *` em `shared/types.ts`. A execução final não possui `diagnostic_codes` nem `diagnostic_locations`.

## Matriz de aceite da rodada

| Item | Status | Critério ainda necessário |
|---|---|---|
| ReDoS em `shared/forms.ts` | 🟢 APROVADO em laboratório | Manter evidência e confirmar no processo institucional de segurança. |
| Compatibilidade cliente/servidor dos formulários | 🟢 APROVADO em laboratório | Homologação operacional de formulários existentes. |
| Regressão de endpoint Mobile | 🟢 APROVADO em testes focados | Reexecutar smoke MySQL Mobile em execução isolada estável; a execução `52273291525` falhou em cenário GPS independente, na linha 440, com `403` onde esperava `200`, sem alteração do smoke nesta rodada. |
| Execução Semgrep | 🟢 APROVADO | Erro técnico eliminado; achados permanecem para triagem. |
| Gitleaks | 🟡 PENDENTE | Revisão dos 11 achados históricos, rotação/invalidação quando aplicável e aceite institucional. |
| Checkov | 🟡 PENDENTE | Decidir e implementar conformidade para `CKV_DOCKER_7` e `CKV_GHA_7`, sem remover salvaguardas. |
| Semgrep | 🟡 PENDENTE | Triar os 1.568 sinais e corrigir os achados de segurança confirmados. |
| Issue #273 — gateway de IA | ⚪ ADIADO | Não implementado, conforme escopo autorizado. |
| Homologação operacional / produção | 🔴 BLOQUEADO | Aceites externos, físicos e institucionais; nenhum deploy realizado. |

## Conclusão

A F07 avançou de erro técnico de execução para uma execução reproduzível e sanitizada, mas não pode ser marcada como aprovada integralmente enquanto houver achados Gitleaks, Semgrep e Checkov. As evidências anteriores aprovadas de R004, SLA e Outbox foram preservadas; a rodada não alterou `main`, produção ou o Mobile.
