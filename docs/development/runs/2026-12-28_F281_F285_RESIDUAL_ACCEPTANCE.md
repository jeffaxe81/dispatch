# F281–F285 — critérios residuais de aceite

Referências: #266, #297, #192, #320, #326 (encerrada), PR #327. Escopo exclusivo integration/master-30-frentes. GLOBAL NO_GO.

## F281 — retenção GPS
- Inventariar pontos, recibos, watermark, auditoria, backups e respectivos responsáveis.
- Submeter finalidade, base legal, prazos e exceções de preservação à aprovação institucional; nenhum prazo presumido.
- Preparar simulação de expurgo sem escrita, com contagens por tenant e sem coordenadas em logs. Aceite: isolamento, preservação do watermark e prova de não regressão após expiração. Não executar expurgo nem migration produtiva.

## F282 — legado
- Inventariar clientes e versões; manter contrato atual até aprovação da migração.
- Testar primeiro POST legado, adoção de sequência, recusa de downgrade, revogação e troca de equipe. Não enfraquecer autorização nem exigir novo contrato sem compatibilidade comprovada.

## F283 — carga
- Status 2026-12-28: laboratório isolado PASS (`runs/2026-12-28_1540_UTC_F283_GPS_LOAD_LAB.md`, run 52329003485). SLA e perfil de carga ainda não definidos por responsável operacional; WAF/borda e observabilidade PENDENTES.
- Preservar R004 52235658951 (39/39, evidência histórica). Definir carga e SLA com responsável operacional; medir p50/p95/p99, erros, saturação, quotas e recuperação em MySQL 8.4 isolado, com múltiplas instâncias. Não extrapolar o ensaio anterior de 32 chamadas.

## F284 — fila offline
- Status 2026-12-28: contrato **v2 revisado** (`runs/2026-12-28_F284_OFFLINE_QUEUE_DURABLE_CONTRACT.md`) com DDL do recibo, ordem de autorização/replay, resposta do replay e matriz de testes; implementação pendente de D8–D11.
- Requisito separado da #326. Definir operações elegíveis, identidade imutável do comando, revisão esperada, TTL, escopo, armazenamento protegido e ACK durável antes de implementação.
- Revalidar autorização, sessão, equipe e revisão a cada reenvio; conflitos e expiração não são reenviados cegamente. Testar restart, perda de ACK, duplicação, ABA e troca de tenant. Não persistir tokens ou coordenadas sem aprovação específica.

## F285 — homologação
- Exigir par Central/Mobile com SHAs exatos, Android físico, HTTPS institucional e aceite independente conforme #192/#297. Registrar evidências sanitizadas e responsáveis.

## Estado
Documento de planejamento, não implementação nem aprovação. Nenhum gate declarado concluído. Confirmar refs e árvore de trabalho no checkout autorizado antes de alterações de runtime. Não fechar #266, não reabrir #326 sem regressão, não implementar gateway IA #273, não mergear/deployar main.
