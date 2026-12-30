# F281 / #266 — Proposta de política de retenção de dados GPS

- UTC: 2026-12-28; Central `integration/master-30-frentes`.
- Documento **de proposta**, não aprovação. Nenhum prazo aqui é institucional: cada valor é uma opção a ser decidida por responsável nomeado.
- Continuação de `runs/2026-12-28_142250_UTC_F281_GPS_RETENTION_PREVIEW.md` (prévia agregada, 7/7 em SQLite) e `runs/2026-12-28_150405_UTC_F282_GPS_LEGACY_COMPATIBILITY.md`.
- GLOBAL NO_GO. Sem expurgo real, migration, merge ou deploy.

## 1. Finalidade e escopo

A Central registra a posição das equipes de campo para despacho operacional, mapa de situação, comprovação de atendimento e auditoria. A política cobre somente dados derivados dessa finalidade. Ficam fora do escopo, sem decisão desta proposta: fotos, evidências, formulários, conversas e integrações externas.

| Componente | Conteúdo | Papel operacional hoje | Classe proposta |
|---|---|---|---|
| `team_locations` | lat/long, precisão, velocidade, rumo, `captured_at`, `received_at`, `capture_id`, `capture_payload_hash`, `capture_scope_org_id` | histórico de trajeto e proteção contra reutilização de UUID | dado operacional com retenção finita (a decidir) |
| `team_location_sequence_receipts` | sessão (hash), organização, equipe, sequência, dispositivo (hash), UUID, hash de payload | garante sequência monotônica e idempotência; sem timestamp de recebimento | dado de integridade (retenção condicionada) |
| `teams.last_location_at / last_latitude / last_longitude` | última posição e watermark | mapa e proteção contra posição antiga sobrescrever a nova | dado corrente (sobrevive à expiração do histórico) |
| `audit_logs` (`location_received`) | ator, equipe, ocorrência, atribuição, `captured_at`; sem coordenadas | rastreabilidade de recebimento | auditoria (retenção a decidir) |
| `gps_actor_request_quotas` | contador por ator e janela | proteção contra abuso | efêmero |

## 2. Lacunas técnicas que condicionam a política

1. **Recibos sem tempo.** `drizzle/0034_team_location_sequence_receipts.sql` não tem coluna de tempo de recibo. Não há como envelhecer recibos com segurança sem coluna nova (migration). Até lá, a proposta conservadora é reter todos os recibos.
2. **Proteção contra UUID reutilizado.** A verificação em `server/dbLegacy.ts` (`recordTeamLocation`) consulta `team_locations` pelo UUID independentemente da organização atual para impedir que um UUID antigo vire nova gravação depois de transferência de equipe. Apagar histórico quebra essa prova, a menos que o UUID passe a ser retido em recibos ou numa tabela dedicada de tombstones.
3. **Recebimento e captura são diferentes.** A quota de gravação usa `received_at`; relatórios por período devem declarar qual data usam. Recibos e reenvios tardios não podem reabrir janela de quota.
4. **Escopo histórico versus atual.** `capture_scope_org_id` preserva a organização da captura. `NULL`/`0` (legado sem escopo) exige reconciliação institucional, não descarte automático.
5. **Backups.** Expurgo no banco ativo não remove cópias de backup. A política precisa dizer se backups seguem a mesma janela (restauração descartando expirados por data) ou se a janela de backup é outra.
6. **Reenvio após expiração.** Um dispositivo que volta online depois do prazo com capturas antigas precisa de decisão: recusar (recomendado), aceitar e reter conforme regra de "atraso tolerado", ou aceitar e expurgar em seguida.

## 3. Decisões a tomar (responsável nomeado, sem presunção)

| # | Decisão | Opções apresentadas | Aprovação necessária |
|---|---|---|---|
| D1 | Prazo do histórico `team_locations` | a definir; precisa cobrir contestação de atendimento e reprodução de despacho | Gestor operacional + encarregado de dados |
| D2 | Prazo dos recibos e da prova de UUID | reter enquanto D1 exigir prova; ou tabela de tombstones com prazo próprio | Arquitetura + encarregado de dados |
| D3 | Prazo da auditoria `location_received` | independente de D1 (auditoria tende a ser mais longa) | Encarregado de dados + jurídico |
| D4 | Capturas atrasadas após expiração | recusar com `410`/conflito de frescor; ou aceitar sem histórico | Operação + Mobile |
| D5 | Backups | janela única ou janela de restauração separada | Infraestrutura + encarregado de dados |
| D6 | Base legal e finalidade formal | formulada pelo encarregado de dados; não preenchida aqui | Encarregado de dados |
| D7 | Acesso e exportação | quem pode consultar trajeto, por quanto tempo, com log | Segurança + encarregado de dados |

## 4. Procedimento futuro de expurgo (somente após aprovação)

1. Coluna de tempo em recibos (migration própria, com revisão de índice).
2. Tabela de tombstones de UUID (se D2 exigir) para manter a prova sem coordenadas.
3. Job de expurgo em lotes, com `LIMIT`, ordenado por data, executando apenas em janela autorizada, registrando apenas contagens agregadas por organização (sem coordenadas).
4. Nenhum expurgo de `teams.last_*`; watermark só avança.
5. Prévia `scripts/gps-retention-preview.mjs` executada antes e depois, com contagens idênticas ao esperado.
6. Homologação em MySQL 8.4 isolado: expirar → reenviar UUID antigo → deve ser recusado/tratado conforme D4, sem duplicidade, sem regressão de sequência e sem gravar em organização atual.
7. Relatório com contagens antes/depois, sem dados pessoais.

## 5. Estado

F281 continua **PARCIAL/BLOQUEADO**: prévia agregada local PASS; falta homologação MySQL 8.4, atribuição de legados `NULL`/`0`, política institucional (D1–D7) e prova de não regressão após expiração. Nenhum expurgo executado. #266/#297 abertas; #273 adiada; GLOBAL NO_GO.
