# Matriz inicial de testes
| ID | Cenário | Estado |
|---|---|---|
| AXD-TEST-000001 | MySQL 8.4: migration, milissegundos, ordem e duplicidade | PENDING |
| AXD-TEST-000002 | Android API 34/35/36: instalação, login, GPS e reconexão | PENDING |
| AXD-TEST-000003 | Central/Mobile ponta a ponta | PENDING |
| AXD-TEST-000004 | Sessões, RBAC, isolamento e concorrência | PENDING |
| AXD-TEST-000005 | Regressão, builds, backup/restore | PENDING |
| Histórico Mobile Quality | Workflow 50501197212 | PASS histórico |
IDs iniciais; reconciliar com testes existentes. Nenhuma execução nova neste registro.

- 23/12/2026 BRT — F03/#265: [capacidade e conclusão de snapshots](runs/2026-12-24_015607_UTC_F03_ISSUE265_SNAPSHOT_CAPACITY.md). Lote anterior `380817d`: [CI 51485768801](https://github.com/jeffaxe81/dispatch/actions/runs/51485768801) SUCCESS, 447/447 arquivos, 5062/5062 testes. Lote atual `42067156` e `4b2f5ac`: antes 10/12, depois 12/12 em Node 24/node:test adaptado; libera concluído apenas sob pressão, recolhe vencidos após SQL, preserva ativos e limite. CI [51486829439](https://github.com/jeffaxe81/dispatch/actions/runs/51486829439) QUEUED na coleta. Mobile APK SUCCESS, matriz Android 34/35 em execução e 36 na fila; sem novo push Mobile. Sem merge/deploy; NO_GO produção.

- 24/12/2026 BRT — F05/#265: [homologação HTTPS do candidato atual](runs/2026-12-24_0510_UTC_F05_ISSUE265_CI_CURRENT_PAIR.md). Qualidade [51486829439](https://github.com/jeffaxe81/dispatch/actions/runs/51486829439) SUCCESS (5065/5065, pager 12/12, 447/447 arquivos, build); Android [51485123716](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123716) SUCCESS APK + API 34/35/36. Workflow corrigido `149f327`: Central do run e Mobile `310dc71`, paths do pager/serviço/router/migrações; PyYAML/guard PASS. [Integração HTTPS MySQL 8.4 51515338480](https://github.com/jeffaxe81/dispatch/actions/runs/51515338480) IN_PROGRESS na coleta. Sem alteração de runtime Mobile/Central, main preservadas, NO_GO.
