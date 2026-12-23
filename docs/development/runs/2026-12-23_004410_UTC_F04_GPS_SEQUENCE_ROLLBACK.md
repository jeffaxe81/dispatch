# F04 — Central #266: rollback da sequência GPS persistente

Data: 2026-12-23 004410 UTC (22/12/2026 BRT). Repositório jeffaxe81/dispatch, branch integration/master-30-frentes. Base imediata `b4514116c474ecf2a536518981fed195547471ae`, que inclui a integração M14 concorrente preservada; baseline GPS `64bc758db2294716178c62eaf005dcf587ddb09e`, Mobile fixado em `aef497e7bf2eb2db9301a8e0ae8c673163755c6b`.

## Escopo e intervenção

A sequência já estava ligada ao serviço oficial `recordTeamLocation`; [R004 anterior](https://github.com/jeffaxe81/dispatch/actions/runs/51206886499/job/158163514401) PASS 37/37, concorrência/replay, e 6/6 workflows de push no SHA 64bc758 PASS. Faltava demonstrar atomicidade quando o último INSERT falha. Não alterar produto, schema/migrations ou Mobile sem defeito funcional comprovado.

Publicado [85c52e8](https://github.com/jeffaxe81/dispatch/commit/85c52e86035e6e7dcd797417fd3bb19d598fdb94), fast-forward sem force, com somente:
- `server/r004SessionRevocation.integration.test.ts`: depois de oito chamadas concorrentes da sequência 3, instalar CHECK temporário no INSERT de auditoria da sequência 5, escopado à equipe sintética/timestamp ISO. A fixture exige NODE_ENV=test, homologation, r004_test, loopback, schema vazio dedicado e versão MySQL 8.4.
- A requisição HTTP ao processo A recebe 500; snapshot lido por conexão independente comprova que histórico, recibos/watermark, última posição com milissegundos e auditoria permanecem iguais. DROP CHECK em finally. Retry com mesmo UUID, sequência 5, payload e timestamp via processo B retorna 200 e ACK com UUID original; exatamente uma amostra, recibo e auditoria novos, mesmo hash SHA-256 no recibo e histórico, mesma sessão/tenant/equipe/dispositivo lógico e TIMESTAMP(3). Replay no A retorna o mesmo ACK sem alteração de estado.
- `.github/workflows/r004-mysql-homologation.yml`: exigir marcador exato AXD_GPS_SEQUENCE_ROLLBACK_PASS; sem relaxamento de testes ou gates.

## Evidências reais

- Parse TypeScript (Node 24 stripTypeScriptTypes + node --check) e YAML local PASS; não confundir com execução MySQL.
- [R004 51210392576 / job 158175322819](https://github.com/jeffaxe81/dispatch/actions/runs/51210392576/job/158175322819): SUCCESS, MySQL 8.4.13 real descartável, 37/37 testes, 0 reprovados, 1/1 arquivo. Novo cenário incorporado ao teste PWA existente, não aumenta artificialmente o total. Log `AXD_GPS_SEQUENCE_ROLLBACK_PASS` às 00:41:27.7812185 UTC; `AXD_GPS_SEQUENCE_PERSISTENT_PASS` às 00:41:27.8489848 UTC. Marcadores `AXD_LOST_ACK_NO_REPLAY_PASS`, `AXD_CLOSURE_FORM_PASS`, `AXD_FIELD_UI_CYCLE_PASS` e `AXD_PWA_CANDIDATE_PAIR_PASS` confirmados no mesmo job para Central 85c52e86035e6e7dcd797417fd3bb19d598fdb94 / Mobile aef497e.
- [Qualidade 51210392484 / job 158175323885](https://github.com/jeffaxe81/dispatch/actions/runs/51210392484/job/158175323885): SUCCESS integral no SHA 85c52e86035e6e7dcd797417fd3bb19d598fdb94, 444/444 arquivos, 5041/5041 testes, 0 reprovados; segurança, TypeScript, proteção offline, build e Docker PASS. Diagnóstico e recuperação isolada PASS; R7 opcional skipped.
- 2/2 novos workflows de push SUCCESS; os seis do candidato 64bc758 são evidências históricas, não somadas a esta execução. [Comentário na #266](https://github.com/jeffaxe81/dispatch/issues/266#issuecomment-7973803304).

## Estado e limites

Rollback transacional específico e retry com UUID original: PASS. Nenhum defeito funcional observado; nenhuma alteração do serviço oficial, do schema de produção ou do Mobile. A issue permanece aberta para requisitos mais amplos de retenção/rate limit, identidade de dispositivo físico e contrato Mobile sequenciado/aceite externo, que não foram executados neste lote. Não afirmar homologação de aparelho físico nem liberar produção. NO_GO, sem merge, deploy ou force push.
