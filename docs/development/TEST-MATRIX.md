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

- 24/12/2026 BRT — #265 [HTTPS MySQL 8.4 51515338480/job 159206206286](https://github.com/jeffaxe81/dispatch/actions/runs/51515338480/job/159206206286) SUCCESS **1/1**; AXD_265_FROZEN_201_INSERT_101_PASS, AXD_265_CURSOR_SCOPE_TAMPER_PASS, AXD_265_FRESH_302_PASS, AXD_265_REVOKE_BETWEEN_PAGES_PASS, AXD_265_CURSOR_HTTPS_PASS, AXD_265_HTTPS_PAIR_PASS. Central `149f32731f31d0a11a262a845de634d87d4a9051`, Mobile `310dc71d6b10325cc684e16c2dc600c3748dfecc`. Gate laboratorial reconfirmado; capacidade externa/multi-instância e aceite físico/institucional permanecem pendentes; NO_GO.

## 2026-12-29 UTC — Lote 1: liberação técnica de laboratório
[Deliberação](runs/2026-12-29_204355_UTC_LOTE1_LIBERACAO_TECNICA_LAB.md): Central 1ed595f qualidade 5231/5231 e auth MySQL PASS; Mobile b54be0e qualidade 3885/3885, Android [52594047774](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774) tentativa 2 SUCCESS (APK + API34/35/36). Reteste exclusivo API34 162794321583 confirmou GPS permission_loss/force_stop e isolamento F284; primeira falha intermitente preservada, causa não comprovada. F284 R004 44/44 no par registrado, PWA lab apenas. GO laboratório no candidato testado; #266/#297 abertas, #273 adiada; scanner bruto FAILURE/aceite anterior, D1–D7, rotação D4, físico/institucional/operacional pendentes. GLOBAL NO_GO produtivo. Nenhum merge/deploy.
