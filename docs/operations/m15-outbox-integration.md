# M15 — entrega autenticada do Outbox do Motor (isolada)

## Arquitetura e contrato

Motor PostgreSQL (transação ativo/auditoria/histórico/outbox) → worker → API REST `POST /api/v1/inventory/outbox/events` → consumidor M15 MySQL/ InnoDB dedicado (recibo + projeção monotônica de versão + auditoria na mesma transação) → ACK durável → confirmação PostgreSQL. A integração não modifica ocorrências, não replica prontuário e não acessa SQL de outro produto.

O token é uma credencial de máquina distinta da credencial usada na consulta REST de ativos. O Despacho armazena SHA-256 do token e organização correspondente, validando autenticação e tenant antes de qualquer acesso ao consumidor. Os tokens não são propagados a navegador, Mobile ou logs. O corpo original é o envelope de Outbox do Motor; aceita JSON UTF-8, até 2 MiB, sem compressão. A resposta HTTP 200 contém exclusivamente ackVersion ("1"), receipt ("durable"), tenantId, eventId, bodySha256 (SHA-256 dos bytes recebidos) e status ("processed", "duplicate" ou "ignored"). O ACK é emitido somente após COMMIT do consumidor real. 401/403/409/422/503, timeout, redirecionamento ou divergência do corpo/recibo não confirmam a entrega. O Motor pode reenviar com o mesmo eventId; duplicidade é detectada por tenant/eventId e fingerprint no MySQL.

## Configuração explícita de laboratório

- Despacho: `ASSET_INVENTORY_OUTBOX_ENABLED=true`, `ASSET_INVENTORY_OUTBOX_CREDENTIALS_JSON` lista de objetos `tenantId` (ID numérico em string) e `tokenSha256` (64 dígitos hexadecimais minúsculos); digest não pode ser compartilhado entre tenants. Rotação permite dois digests do mesmo tenant temporariamente.
- `DISPATCH_M15_HOMOLOGATION_MYSQL_URL`: banco e conta dedicados do M15, conforme `docs/releases/sql/dispatch-m15-homologation.sql`, provisionado fora da aplicação. Sem fallback para memória, SQLite ou banco produtivo. Não expor esse schema por outro ingresso. `ASSET_INVENTORY_HOMOLOGATION_ENABLED=false`: ingresso legado e ingresso Outbox são mutuamente exclusivos no mesmo processo.
- Motor: `INVENTORY_OUTBOX_DISPATCH_ENABLED=true`, `INVENTORY_OUTBOX_DATABASE_URL` (PostgreSQL local de homologação/teste), `INVENTORY_OUTBOX_DISPATCH_BASE_URL` (origem HTTPS ou HTTP apenas em loopback literal), `INVENTORY_OUTBOX_DISPATCH_TENANT_ID`, `INVENTORY_OUTBOX_DISPATCH_TOKEN` (32 bytes aleatórios em base64url, 43 caracteres). Executar `pnpm build && pnpm outbox:dispatch` separadamente. Não usa `pnpm start` para ativar entrega.

Produção recusada (não registrar/iniciar com NODE_ENV=production); nenhuma migration automática. Para parar, desligar o worker e a flag de ingresso antes de alterar credenciais/destino; não apagar os recibos ou marcar eventos publicados manualmente. Um marcador de entrega por evento/tenant significa um destino lógico autorizado, não fanout. Um evento inválido ou permanentemente rejeitado permanece pendente com backoff; monitorar e reconciliar sem alterar seu identificador.

## Evidência e aceite

O workflow `inventory-outbox-e2e.yml` usa os dois bancos reais descartáveis e checkout do SHA exato público do Motor (1bc749f06de188a9c004743b57fe6761abae3924), sem segredos institucionais. A prova cria eventos via AssetService, usa PostgresOutboxStore + OutboxWorker + DispatchOutboxPublisher, HTTP real e registrar M15 MySQL. Simula perda do HTTP após COMMIT, verifica pendência no Motor, reinicia o receptor e confirma replay idêntico sem nova projeção, ordem de versões, tenant errado e conflito. O resultado só é PASS quando a CI conclui. Esta prova não autoriza implantação nem valida HTTPS institucional; NO_GO.
