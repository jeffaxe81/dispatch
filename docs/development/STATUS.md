# Estado histórico — 2026-12-19
GPS Central: schema TIMESTAMP(3), migration 0030 e proteção de ordenação/idempotência observados por inspeção estática; homologação MySQL real PENDING. Mobile: commit 214ea312fa0130f6fd8ccdd7db6a41c9689288e0 corrige limpeza de watcher; workflow 50501197212 PASS na última consulta; Android 50501197238 PENDING na última consulta. Reconsultar estado remoto. Integração, regressão, builds e gate V1.0 PENDING até evidência. Nenhuma homologação nova neste lote documental.

## 2026-12-19 · atendimento em campo
[F05/F09 · ciclo de ocorrências](runs/2026-12-19_183722_UTC_F05_OCORRENCIAS.md). PASS no escopo testado: Mobile 086a2c69a7e0 (3739 testes), Central 54f22c67b340 + f2d27ff13fb7 (4840 testes e 21 no MySQL 8.4.13). Android 50524645069 PASS (APIs 34/35/36) com a Central anterior. PENDING: fluxo integrado na interface real com a nova Central e liberação institucional. Produção NO-GO.

## 2026-12-19 · PWA integrada
[AXD-TEST-000005](runs/2026-12-19_190716_UTC_F05_PWA.md) PASS em Chrome com Mobile a8afc339c3c7, Central f4cafc2e4838 e MySQL 8.4.13. Verificado o ciclo desde o aceite até a conclusão, inclusive descarte de rascunho após alteração externa. Despacho preparado pelo backend. Android nativo permanece em laboratório. Produção NO-GO.

## 2026-12-19 · Formulário obrigatório
[AXD-TEST-000006](runs/2026-12-19_1919_UTC_F06_FORM.md) · PASS [PWA e MySQL 8.4.13](https://github.com/jeffaxe81/dispatch/actions/runs/50528961641/job/155910890621), 21/21. HTTP 412 sem mudança de estado, revisão, evento ou auditoria de transição. Após regularização sintética e atualização, uma conclusão e uma nova auditoria.

AXD-TEST-000007 · Mobile 6c3906a8b7735363ee5b1057cf05413a03ca9c81 · [GPS Android 34/35/36](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50529760293) PASS em emuladores com Central f47c3a9780d1. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2203-P10
[Relatório de execução](runs/2026-12-19_2203_UTC_PARALLEL10.md): GPS Mobile corrigido (9 FAIL/1 PASS antes, 10 PASS/0 FAIL depois, 10 processos Node concorrentes); código `65c33393cab56d12db325b62d479f001b3163820`, regressões `c92e486b351c03c7a134796ea264004355194e03`. Central `1d0eb45c7961d34fcb2e589bdef892aecd48b34b` acrescenta teste de perda de ACK após commit; sintaxe PASS, R004 MySQL/Chrome PENDING. Android anterior 50529760293 e R004 anterior 50528961641 com jobs success; não homologam estes novos SHAs. Build/Vitest integral PENDING; produção NO-GO.

## 2026-12-19 · AXD-20261219-2214-P10
[Relatório P10](runs/2026-12-19_2214_UTC_PARALLEL10_SECURITY.md): R004 perda de ACK PASS [50545452898](https://github.com/jeffaxe81/dispatch/actions/runs/50545452898), concorrência status/jornada com correção `b966fb723c960045da321f416edfe28ed9e5027b` e teste `3c7ceb7f77a4e20ebd351d26b91a09ef883f6a23` PASS 22/22 [50546857369](https://github.com/jeffaxe81/dispatch/actions/runs/50546857369), MySQL 8.4.13. Mobile negativa de sessão concorrente 10 PASS locais paralelos, Vitest 3760/3760 [50546778583](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50546778583) em `f69858cbebee94578be93263a54dbbbd92095dc1`. API36 FAIL ADB unroot [50545606842](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50545606842), corrigida `4bc827337d94812bbcba6e1002b84b3df0e2e264` / `56f1f57a42a3a46b26c73fa0bbb9f6c675fc06fa`, 8 testes sintéticos PASS; rehomologação real pendente. R004 novo pin `befb5bce037b8edd6e24f2e7cce99e979c49a3b9` [50547041304](https://github.com/jeffaxe81/dispatch/actions/runs/50547041304) PENDING na consulta. Novo build/Android, dispositivo físico e login institucional PENDING. Produção NO-GO.

## Adendo verificado às 22:21 UTC
[R004 50547041304/job/155967452610](https://github.com/jeffaxe81/dispatch/actions/runs/50547041304/job/155967452610) PASS 22/22 contra MySQL 8.4.13, Central `befb5bce037b8edd6e24f2e7cce99e979c49a3b9` e pin Mobile `f69858cbebee94578be93263a54dbbbd92095dc1`. Log efetivo `AXD_LOST_ACK_NO_REPLAY_PASS` às 22:21:05 UTC; novo teste concorrência status/jornada PASS. Portanto o R004 com novo pin NÃO está mais pendente. Qualidade Mobile 50546996247 success (commit `56f1f57a42a3a46b26c73fa0bbb9f6c675fc06fa`); Android real pós-correção ainda sem resultado final, verificar workflow do HEAD. Qualidade Central 50546857316 teve job de instalação/teste/build cancelado; não declarar PASS no candidato novo. Produção NO-GO.
