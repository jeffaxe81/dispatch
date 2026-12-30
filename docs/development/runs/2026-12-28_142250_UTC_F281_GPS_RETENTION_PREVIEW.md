# F281 / #266 — prévia não destrutiva da retenção GPS

- UTC: 2026-12-28 14:22:50; Central `integration/master-30-frentes`.
- Base `231c9e01ac9419ba3224274db73a66b40d1d5da0`; código `9749ca02b3aa44a4eb6e17236fd2a13f74c6d327`.
- Main Central `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`; Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19`, main `e1cc3738fbe33140b11e629238a812491c754f5f`; nenhuma alteração Mobile ou main.
- Escopo: inventário/simulação laboratorial, não expurgo; GLOBAL NO_GO.

## Descoberta e decisão conservadora

`server/dbLegacy.ts` usa recibos por sessão/organização/equipe (maior sequência + UUID), histórico por ator/equipe/UUID independentemente do tenant atual, deduplicação de tupla legada, quota por hora de recebimento e watermark do mapa em `teams.last_location_at`. Remover histórico pode alterar a proteção contra UUID reutilizado após transferência, e remover recibos pode regredir o limite monotônico. `drizzle/0034_team_location_sequence_receipts.sql` não tem timestamp de recibo e prevê cascade ao apagar a sessão. Não existe prazo aprovado neste lote.

| Componente | Inventário F281 | Proteção/limitação |
|---|---|---|
| `team_locations` | contagem total e anterior ao corte tanto em captured_at quanto received_at, separando presença de identidade de captura | escopo histórico capture_scope_org_id; não usar organização atual da equipe; NULL/0 fora dos relatórios por tenant, precisam reconciliação institucional; sem candidatos autorizados |
| `team_location_sequence_receipts` | contagem total e fluxos distintos por sessão/organização/equipe | preservar todos os recibos, inclusive maior sequência; ausência de timestamp impede envelhecimento confiável |
| `teams` | quantidade de equipes e watermarks por organização atual | independente do histórico; não alterar posição, watermark ou equipe |
| `audit_logs` | inventário estático do evento location_received (resource/actor/ocorrência/atribuição), não contagem histórica por tenant | não deduzir escopo pelo proprietário atual; exigir mapeamento auditável e autorização separada |
| Backups/sessões/quotas | dependências reconhecidas, inventário físico e política PENDING | backup/restore, remoção em cascata, janela de quota e reenvio precisam validação própria |

## Artefato e execução

`scripts/gps-retention-preview.mjs` exporta `buildGpsRetentionPreview(organizationId, cutoff)`: três SELECTs parametrizados, sem conexão, execução automática, rota, cron, logs, coordenadas, hashes, IDs individuais ou escrita. Corte é um Date UTC explícito, com milissegundos; não é prazo institucional. Somente organização histórica positiva. A contagem de identidade ausente **não é** autorização de descarte. Para futura homologação, executar os SELECTs com parâmetros em banco MySQL 8.4 de laboratório, usuário apenas SELECT, sessão UTC e snapshot consistente somente leitura; não publicar dados de produção, não criar migration. Revisar EXPLAIN e limites de custo antes de qualquer uso amplo.

`node --test scripts/gps-retention-preview.test.mjs` em Node 24.24.0, SQLite em memória com fixture sintética e PRAGMA query_only: RED 0/7 (placeholder sem implementação), GREEN 7/7. Isolamento histórico após transferência, limite estrito de milissegundos e dupla data, fluxos distintos, mapa separado, tenant vazio, entradas inválidas e invariância de contagens/watermarks. `node --check` dos dois scripts PASS. YAML do novo step Qualidade parse PASS. Arquivos publicados e relidos exatamente iguais. SHA256 código `1b111db755cf6b7d74339bdc2989ef550142bc2b63e0cba3b71b937868b67c21`; teste `768911c8ebbf5f2e961c41fda5f203f3deeb44f499fcd9e9fa14683e8855001d`.

Não houve clone completo: TLS do espelho rejeitado por cadeia autoassinada; não contornado. `pnpm test` local não executou por ausência de manifesto no checkout isolado. Não há MySQL/Docker local; SQL sobre SQLite é prova de comportamento das consultas, **não** homologação MySQL, de expurgo ou de replay após expiração. Qualidade [52314291833](https://github.com/jeffaxe81/dispatch/actions/runs/52314291833) e scanners [52314292523](https://github.com/jeffaxe81/dispatch/actions/runs/52314292523) em andamento na coleta; reconsultar o HEAD documental se houver cancelamento por concorrência. Não alterar CIs aprovadas nem reabrir #326.

## Aceite parcial e próximos passos

F281 parcial: prévia agregada local PASS; MySQL 8.4, adequação de índices, atribuição dos legados, propriedade/responsáveis dos backups e auditoria, política institucional, proteção de UUID e não regressão após expiração continuam PENDING/BLOCKED. Nenhum DELETE, UPDATE, purge, migração, merge ou deploy. F282: verificar lacunas reais de compatibilidade e inventário de versões; não tornar sequência obrigatória sem contrato. F283: definir perfil de carga e WAF/SLA; F284: contrato novo para fila durável separado da #326; F285: validação físico/institucional/independente. #266 e #297 abertas; #273 adiada sem gateway IA. GLOBAL NO_GO.
