# Lote 1 — #266 validação de lacunas GPS

Data: 2026-12-28 21:20 BRT. SHA: `ba1b1c88` (branch `integration/master-30-frentes`). F281/F282/F283 preservadas; nenhuma regra que impede GPS sem ocorrência ativa autorizada foi alterada; nenhum expurgo nem atribuição de registros legados (D1–D7 pendentes).

| Lacuna | Evidência no SHA | Estado |
|---|---|---|
| Vínculo ocorrência ativa/agente | `server/gpsIncidentAuthorization.test.ts` (local PASS); R004 `AXD_GPS_ADMISSION_REVISION_FENCE_PASS` | Coberta |
| Transferência autorizada | `7fa0ea08` alinhou fixture: transferência de equipe para outro tenant → 403 antes de mudar escopo, UUID cruzado → 409; [Native auth 52415537615](https://github.com/jeffaxe81/dispatch/actions/runs/52415537615) SUCCESS | Coberta |
| Sequência e idempotência | `teamLocationSequence`, `teamLocationCapture` (local PASS); R004 `AXD_GPS_SEQUENCE_ROLLBACK_PASS`, `AXD_GPS_SEQUENCE_PERSISTENT_PASS` | Coberta |
| Concorrência / ABA / ms | R004 revisão monotônica `AXD_GPS_ADMISSION_REVISION_FENCE_PASS`, carga limitada `AXD_GPS_BOUNDED_LOAD_PASS` | Coberta em laboratório MySQL |
| Rollback / replay | `gpsRequestQuotaRollback.test.ts`; R004 `AXD_GPS_REQUEST_QUOTA_ROLLBACK_PASS` | Coberta |
| Quotas | R004 `AXD_GPS_ACTOR_REQUEST_QUOTA_PASS`, `AXD_GPS_ACTOR_WRITE_QUOTA_PASS`, `AXD_GPS_CLUSTER_INGRESS_PASS` | Coberta |
| Isolamento multi-tenant | R004 HTTP/PWA (GPS com tenant divergente recusado) | Coberta em laboratório |
| Consistência / retenção | [F281 MySQL 52404291904](https://github.com/jeffaxe81/dispatch/actions/runs/52404291904) (inventário agregado NULL/0), [F283 carga 52404291795](https://github.com/jeffaxe81/dispatch/actions/runs/52404291795) SUCCESS | Coberta em laboratório |

Nenhuma lacuna técnica nova comprovada nesta rodada além das já corrigidas (fence de revisão, transferência). Pendentes e fora do escopo técnico: decisões institucionais D1–D7 (retenção/LGPD, legado), homologação em aparelho Android físico, aceite operacional e desempenho com limiar institucional. #266 permanece aberta.
