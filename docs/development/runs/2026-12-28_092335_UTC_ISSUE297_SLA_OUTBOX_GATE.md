# #297 F13/F14/F17/F20 — recuperar homologação MySQL de SLA/notificações e Outbox

- Baseline local/remota `4423a0e44873b60441f0193c20c1f353779cbf72`, checkout limpo, branch exclusiva `integration/master-30-frentes`. Main inicial `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`.
- Lote anterior #266: R004 [52235658951](https://github.com/jeffaxe81/dispatch/actions/runs/52235658951) 39/39 SUCCESS; sessão [52235658919](https://github.com/jeffaxe81/dispatch/actions/runs/52235658919) SUCCESS; [Qualidade 52235658893/job 161533268280](https://github.com/jeffaxe81/dispatch/actions/runs/52235658893/job/161533268280) SUCCESS 5142/5142 em 454 arquivos, build/Docker e imagem de recuperação. Todos no SHA exato. Não repetir R004, carga ou sessão por esta mudança de CI.
- A carga anterior 32 chamadas em dois processos, 16 ACK/16 conflitos, 355 ms total, p50 295 ms, p95 348 ms, max 352 ms permanece prova de laboratório, não SLA de produção.

## Lacuna comprovada dos gatilhos

Os workflows [SLA MySQL 51301530246](https://github.com/jeffaxe81/dispatch/actions/runs/51301530246) e [Integration outbox MySQL 51301530218](https://github.com/jeffaxe81/dispatch/actions/runs/51301530218) foram SUCCESS em d77d795 em 23/12. O runbook D-012I I5E exige Qualidade e SLA MySQL no mesmo HEAD. A branch atual não constava no evento push de ambos, e desde d77d795 houve mudanças compartilhadas em dbLegacy.ts, drizzle/schema.ts e migrations 0038/0039. A CI geral não executa estes ensaios MySQL separados. Não assumir PASS do novo candidato sem execução.

## Correção limitada a CI

- Os dois workflows originais passaram a aceitar workflow_call, sem remover/alterar os gatilhos existentes de PR, feature push e dispatch manual, nem seus jobs/comandos, bancos descartáveis de homologação ou permissões.
- Dois chamadores locais separados (v1-sla-mysql.yml, v1-integration-outbox-mysql.yml) executam as suítes reais no SHA do push exclusivamente na branch autorizada, com paths de domínio, helpers, schema, manifestos, configs e workflows. Alteração documental isolada não os dispara e uma alteração em um único domínio não dispara desnecessariamente o outro; dependências compartilhadas disparam ambos.
- Não criar banco produtivo, não enviar notificações reais, não habilitar scheduler/provider, não alterar runtime ou API. A proteção de schema vazio, local e descartável permanece intacta.

RED: 2/2 testes de contrato falharam por ausência dos chamadores. GREEN: 2/2; regressão de configuração 14/14 em 3 arquivos, TypeScript dos dois ensaios MySQL PASS (tsconfig.sla-mysql.json e tsconfig.integration-outbox-mysql.json), git diff --check PASS. CI MySQL real e Qualidade no candidato PENDING até logs e conclusão.

F13/F14/F17 permanecem pendentes até verificação das suítes reais; mesmo se verdes, recibos internos, CAS/fencing, retry/rollback e isolamento não comprovam entrega externa real, SLA institucional ou segurança integral REST/webhooks. F07 scanners independentes ainda pendentes, D-005B sem infraestrutura externa autorizada, #273 adiada sem IA, #266 e #297 abertas. Main e produção preservadas, **NO_GO**.
