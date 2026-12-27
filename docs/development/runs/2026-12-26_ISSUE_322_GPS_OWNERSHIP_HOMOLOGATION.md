# Issue #322 — GPS: homologação do candidato

Data: 26/12/2026. Repositório `jeffaxe81/dispatch`. PR #323 (rascunho), branch `feat/issue-322-gps-dispatch-ownership`.

- Dependência PR #321, head `ff27913d7474c3788e76f3be34b9bad4c48d88d5`: 14/14 checks aprovados na homologação anterior.
- Candidato funcional #322: `da2c7d334a1d3a47a629930bf8f4f6145aa1c7f7`. [Smoke MySQL 8.4 52021093080](https://github.com/jeffaxe81/dispatch/actions/runs/52021093080), job 160845403550: success, incluindo migrações, sessões/replay/reset/concorrência/indisponibilidade e armazenamento HTTP PUT/recuperação.
- Nenhum outro check foi disparado nesse SHA pelo PR empilhado: `quality.yml`, `r004-mysql-homologation.yml` e `gps-pwa-https.yml` têm filtros na base do pull request que não incluem `feat/issue-320-dispatch-ownership`.
- Para executar os gates existentes, a base do PR #323 foi alterada para `main` apenas como metadado do PR. A branch `main` permanece no SHA `288f6addecc72296ebfc802a0d4dafbdeade29b5`. O PR #323 continua rascunho; sem merge, deploy ou modificação das definições de CI.
- Este registro é exclusivamente documental. Não altera código ou critérios de teste. O evento synchronize do PR deve iniciar os checks de acordo com os filtros existentes. O smoke aprovado não será reacionado manualmente.

## Gates pendentes no candidato #322

1. Qualidade: typecheck, suites e build aplicáveis.
2. R004 MySQL real: posse individual, caso ambíguo, revogação concorrente, sequências e efeitos atômicos.
3. GPS PWA HTTPS e integração Central/Mobile; Android em ambiente isolado conforme escopo e pin do Mobile.
4. Corrigir apenas falhas comprovadas; preservar a decisão NO_GO até evidências concluídas e aceite operacional. Não confundir smoke de sessões/storage com homologação da posse GPS.
