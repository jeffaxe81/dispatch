# R1 — Runbook de Homologação Externa do Inventário ↔ Despacho

Issue pai: #89  
Subtarefa: #95  
Workflow: `.github/workflows/inventory-external-homologation.yml`

## 1. Objetivo

Executar, em ambiente real de homologação, a validação externa da integração entre o Motor de Ativos/Inventário e o Sistema de Despacho, produzindo evidências rastreáveis para a decisão final de GO/NO-GO do ciclo R1.

Este procedimento **não autoriza produção** e não executa deploy, migration, `db:push`, grants ou qualquer escrita administrativa em ambiente produtivo.

## 2. Pré-requisitos obrigatórios

Antes de disparar o workflow manual, validar que o GitHub Environment `homologation` está criado e contém somente dados do ambiente de homologação.

### Variables do environment

- `ASSET_MOTOR_BASE_URL`: URL HTTPS do Motor de Ativos em homologação.
- `DISPATCH_BASE_URL`: URL HTTPS do Despacho em homologação.
- `HOMOLOGATION_TENANT_A`: tenant principal de teste.
- `HOMOLOGATION_TENANT_B`: segundo tenant, distinto do tenant A, usado para teste negativo de isolamento.
- `HOMOLOGATION_USER_ID`: usuário de homologação autorizado no tenant A.
- `HOMOLOGATION_INCIDENT_REFERENCE`: ocorrência de homologação válida para vínculo com ativo.
- `HOMOLOGATION_TIMEOUT_MS`: opcional; usar apenas se o timeout padrão de 3000 ms não for adequado ao ambiente.

### Secret do environment

- `HOMOLOGATION_AUTH_TOKEN`: token exclusivo de homologação com o menor privilégio suficiente para os testes.

Nunca registrar o token em issue, PR, artifact, screenshot, log manual ou documento.

## 3. Dados mínimos de homologação

Preparar previamente:

1. Tenant A com ao menos um ativo pesquisável contendo código compatível com a consulta do harness (`PST`), detalhe acessível e localização válida.
2. Tenant B distinto, sem acesso ao ativo do tenant A.
3. Usuário de homologação autorizado no tenant A.
4. Uma ocorrência de homologação existente e apropriada para receber vínculo de ativo.
5. Endpoint de eventos do Despacho disponível em `/homologation/events`.
6. Logs de aplicação com pesquisa por `correlationId` habilitada no Motor e no Despacho.

## 4. Pré-check manual

Antes da execução:

- [ ] Confirmar que as duas URLs são HTTPS e não apontam para produção.
- [ ] Confirmar que tenant A e tenant B são diferentes.
- [ ] Confirmar que o usuário pertence ao tenant A.
- [ ] Confirmar que a ocorrência é exclusivamente de homologação.
- [ ] Confirmar que o token está armazenado somente como secret do environment.
- [ ] Confirmar que não há nenhuma variável produtiva herdada no job.
- [ ] Confirmar acesso aos logs para consulta posterior dos correlation IDs.

Se qualquer item falhar, **não executar**.

## 5. Execução do workflow

No GitHub Actions:

1. Abrir o workflow **Inventory external homologation**.
2. Selecionar **Run workflow**.
3. Executar exclusivamente a partir da branch `main`.
4. Se o environment exigir aprovação, revisar os dados antes de autorizar.
5. Aguardar a conclusão integral do job.

O workflow deve falhar fechado se a configuração obrigatória estiver ausente ou se o ref não for `main`.

## 6. Fluxo funcional esperado

O harness executa a seguinte sequência:

1. Pesquisa de ativo no Motor.
2. Leitura do detalhe do ativo.
3. Leitura da localização.
4. Tentativa de leitura do mesmo ativo pelo tenant B, antes de qualquer mutação.
5. Criação do vínculo com a ocorrência de homologação, replay idempotente e leitura das referências para confirmar uma única gravação.
6. Envio de evento `asset.updated` versão `1` para o Despacho.
7. Replay do mesmo evento.
8. Envio de evento com versão incompatível (`999`).
9. Geração de relatório JSON e Markdown com checks e correlation IDs.

## 7. Critérios de aceite por check

### `asset-search`

**PASS:** página válida e todos os ativos pertencem ao tenant A, com identificadores válidos.  
**FAIL:** erro HTTP, página inválida, retorno vazio, ID inválido ou qualquer ativo de outro tenant.

### `asset-detail`

**PASS:** detalhe retorna o mesmo tenant e ativo pesquisado com versão inteira positiva compatível com M15.  
**FAIL:** divergência de identidade/versão, autorização inesperada ou erro HTTP.

### `asset-location`

**PASS:** localização pertence ao mesmo tenant/ativo, com latitude e longitude numéricas dentro dos limites geográficos.  
**FAIL:** ausência, identidade divergente ou coordenadas inválidas.

### `dispatch-reference-link`

**PASS:** resposta confirma tenant, ativo, ID do vínculo, referenceType, referenceId, source=dispatch e idempotencyKey enviados segundo o contrato do Motor.  
**FAIL:** erro HTTP, confirmação incompleta/divergente ou necessidade de acesso direto ao banco do Despacho.

### `dispatch-reference-replay` e `dispatch-reference-readback`

**PASS:** somente após confirmação válida, repetir a mesma solicitação retorna o mesmo ID; leitura das referências confirma exatamente uma com a chave esperada.
**FAIL:** ID divergente, duplicidade, dado de outro tenant/ativo ou falha de leitura. Não realizar POST após confirmação incerta.

### `tenant-isolation`

**PASS:** antes de qualquer escrita, o pedido cruzado recebe `403 authorization.forbidden` ou `404 asset.not_found` no envelope do Motor, com correlationId correto e mensagem canônica sem metadados adicionais.  
**FAIL:** HTTP 401 não comprova isolamento; erros genéricos de proxy, divergência de correlação ou retorno de dados protegidos também reprovam o gate. Esse teste demonstra negação do pedido cruzado, não substitui homologação com identidades institucionais distintas.

Qualquer falha de isolamento implica **NO-GO imediato**.

### `event-processed`

**PASS:** a primeira entrega confirma o eventId com `processed` ou com `ignored` e razão explícita `stale_version` quando a versão já consta no ledger.  
**FAIL:** contrato rejeitado sem motivo previsto ou processamento inconsistente.

### `event-replay-idempotent`

**PASS:** replay retorna status `duplicate` sem repetir efeito operacional.  
**FAIL:** replay produz segundo efeito ou altera estado crítico.

### `event-unsupported-version-fail-closed`

**PASS:** versão não suportada retorna HTTP 422 com código `asset_event.unsupported_version`.  
**FAIL CRÍTICO:** versão incompatível é processada como válida.

## 8. Teste controlado de indisponibilidade do Motor

O workflow principal valida o caminho normal. A execução é interrompida na primeira etapa reprovada; não envia vínculo/evento/replay a partir de resposta inválida ou incerta. O relatório PASS não substitui login institucional nem a validação de efeitos operacionais reais. A degradação deve ser verificada separadamente em homologação, sem alterar produção.

Procedimento recomendado:

1. Usar uma janela de homologação autorizada.
2. Tornar o endpoint do Motor temporariamente indisponível por mecanismo reversível do próprio ambiente de homologação, ou apontar uma sessão isolada do Despacho para um endpoint deliberadamente indisponível de teste.
3. Validar que o core do Despacho continua operacional.
4. Validar que ocorrências, mapa, autenticação e navegação principal permanecem disponíveis.
5. Validar que o painel de ativos apresenta erro controlado com possibilidade de retry.
6. Restaurar imediatamente o endpoint normal.

**Não** simular indisponibilidade por desligamento de produção, alteração de DNS produtivo, firewall produtivo ou mudança destrutiva de infraestrutura.

Critério: a indisponibilidade do Motor não pode impedir o funcionamento do core do Despacho.

## 9. Coleta de evidências

Após a execução:

1. Baixar o artifact `inventory-external-homologation-<run_id>`.
2. Preservar:
   - `inventory-external-homologation.json`;
   - `inventory-external-homologation.md`.
3. Registrar no issue #89:
   - run ID;
   - commit SHA da `main` executada;
   - data/hora;
   - resultado PASS/FAIL;
   - lista dos correlation IDs;
   - evidência do teste de indisponibilidade;
   - evidência de que tenant B não acessou dados do tenant A.
4. Nos logs do Motor e do Despacho, pesquisar cada `correlationId` e confirmar a mesma cadeia de rastreabilidade.

Não copiar tokens, cookies, Authorization headers ou credenciais para o issue.

## 10. Evidência mínima para encerramento do #89

O ciclo R1 somente pode ser fechado quando houver:

- [ ] workflow externo real concluído com `PASS`;
- [ ] dois tenants usados no teste negativo;
- [ ] isolamento de tenant validado;
- [ ] vínculo de ativo validado;
- [ ] evento versão `1` processado;
- [ ] replay tratado como duplicado;
- [ ] versão incompatível rejeitada em fail-closed;
- [ ] correlation IDs confirmados nos logs;
- [ ] degradação com Motor indisponível validada;
- [ ] rollback operacional ensaiado/documentado;
- [ ] nenhuma mudança produtiva executada durante a homologação;
- [ ] decisão final registrada como `GO` ou `NO-GO`.

## 11. Critérios de NO-GO

Aplicar **NO-GO** se ocorrer qualquer um dos seguintes:

- violação de isolamento multi-tenant;
- bypass de autorização;
- acesso direto entre bancos de produtos;
- incompatibilidade REST/eventos sem fail-closed;
- replay com efeito duplicado;
- evento do Motor alterando automaticamente estado crítico de ocorrência;
- indisponibilidade do Motor interrompendo o core do Despacho;
- ausência de rastreabilidade por correlation ID;
- falha de build/package/health relacionada à versão candidata;
- rollback não executável ou não auditável.

## 12. Decisão final

### GO

Somente quando todos os critérios obrigatórios estiverem PASS e as evidências estiverem anexadas/versionadas.

### GO COM RESSALVAS

Pode ser usado apenas para preparação de release quando não houver risco crítico aberto. Não autoriza produção por si só.

### NO-GO

Obrigatório para qualquer falha de segurança, tenant isolation, autorização, contrato sem fail-closed, integridade operacional ou rollback.

## 13. Rollback documental

Se a sessão detectar falha crítica:

1. Interromper a homologação.
2. Preservar artifacts, logs e correlation IDs.
3. Registrar o SHA executado e o motivo da falha.
4. Restaurar a configuração anterior do ambiente de homologação, quando houver alteração temporária de endpoint.
5. Validar login, ocorrência, mapa e `/health/live`.
6. Confirmar que o Despacho voltou ao estado homologado anterior.
7. Abrir item corretivo no backlog antes de repetir a sessão.

## 14. Estado atual

Este runbook prepara a execução operacional. A homologação externa **não deve ser considerada concluída** até existir um run real do workflow contra instâncias reais de homologação com evidências anexadas ao issue #89.

Produção permanece **NO-GO** até autorização específica e separada.

## Persistência local de recibos M15 (laboratório)

Desde o lote de ordenação e deduplicação durável, o runtime não produtivo
com `ASSET_INVENTORY_HOMOLOGATION_ENABLED=true` exige
`ASSET_INVENTORY_HOMOLOGATION_STATE_PATH`: caminho absoluto de arquivo
dedicado `.sqlite`, privado (modo 0600), em volume local persistente, gravável
pelo usuário do processo. Não compartilhe o arquivo com o Motor, instalações
distintas, nem execute múltiplas instâncias sobre ele como se fosse um inbox
distribuído. O endpoint permanece proibido em produção.

O arquivo contém somente fingerprints, versão máxima por tenant/ativo e
metadados temporários de auditoria pendente, sem armazenar o payload do
ativo. Não o inclua em artefatos ou logs. Preserve-o na reinicialização e
nos backups de laboratório. Uma entrega de versão já aplicada pode retornar
`ignored` com `reason=stale_version`; o harness registra essa distinção, e
um replay com o mesmo identificador e conteúdo retorna `duplicate`.
Identificador com conteúdo divergente retorna HTTP 409; envelope inválido
retorna HTTP 400.

Uma interrupção enquanto a projeção está marcada como `applying` retorna
HTTP 503 `asset_event.reconciliation_required` para o ativo afetado: não
apague o recibo, não force replay e não reinicie esperando resolver a
incerteza. Verifique o efeito da projeção no destino controlado e use o
processo de reconciliação autorizado (F08 permanece pendente). A SQLite
persiste recibo e marca de versão, não torna atômicos efeitos externos.
Múltiplas instâncias e confirmação perdida continuam gates separados.

Rollback: desabilitar a homologação, preservar o arquivo e evidências,
reverter o código na branch autorizada; não reutilizar o estado com uma
versão incompatível ou apagar o arquivo para simular sucesso. Não há
migration MySQL ou acesso direto à base do Motor neste lote.


## F07/F08 — modo compartilhado MySQL (laboratório)

O backend SQLite mantém o suporte a laboratório **único** e agora retém
lock exclusivo do arquivo enquanto aberto. Uma segunda instância com o
mesmo arquivo falha na abertura; use MySQL para concorrência entre
instâncias. Não compartilhe SQLite por rede nem use arquivos independentes
para simular um inbox distribuído.

Para o modo compartilhado, provisionar apenas em banco **novo, exclusivo de
homologação do Despacho**, chamado `dispatch_m15_homologation`, as três
tabelas InnoDB de [dispatch-m15-homologation.sql](sql/dispatch-m15-homologation.sql).
Não é migration automática da base principal, nem acesso ao banco do Motor.
O usuário exclusivo `dispatch_m15_hml` precisa somente de SELECT, INSERT e
UPDATE nessas tabelas em runtime; a criação é administrativa e separada.
Configurar `DISPATCH_M15_HOMOLOGATION_MYSQL_URL` no secret manager do
laboratório, com a mesma base em todas as instâncias (TLS com verificação
de identidade para hosts não loopback), e deixar
`ASSET_INVENTORY_HOMOLOGATION_STATE_PATH` vazio. Nunca usar credenciais
ou DSN de produção. Os dois modos são mutuamente exclusivos.

O modo compartilhado persiste apenas metadados: hash do par tenant/evento,
fingerprint imutável, watermark monotônico tenant/ativo e auditoria
sanitizada da entrega. Não armazena payload do ativo nem altera estado de
ocorrência; não executa callbacks externos. Recibo, versão e auditoria
primária são confirmados na mesma transação MySQL. A repetição do envelope
original após perda do ACK da transação retorna duplicado se o commit
ocorreu, ou aplica uma única vez se foi revertido. Resposta 503 não autoriza
um novo identificador; reenvie com o mesmo conteúdo e ID. Falhas de
conexão/lock/commit não provocam retry interno.

Não alternar de SQLite para MySQL sobre entregas em andamento nem iniciar
uma base vazia como se preservasse os recibos anteriores: interromper
ingresso, preservar ledger original e reconciliar o histórico antes de
qualquer mudança; o ensaio automatizado usa um schema descartável novo.
Em callbacks externos personalizados do consumidor local, somente
`ProjectionNotAppliedError` representa prova explícita de ausência de
efeito (por exemplo rollback confirmado). Qualquer outro erro deixa o
ativo em estado applying/reconciliação, inclusive após reinício. Não há
reconciliação automática de efeitos de sistemas externos arbitrários.

O workflow isolado `Inventory M15 concurrency MySQL 8.4 (isolated)` testa
dois pools independentes, concorrência, isolamento, commit confirmado com
ACK sinteticamente perdido e rollback real antes do commit. O teste roda
somente contra schema descartável de loopback com opt-in. O ambiente
institucional externo, a implantação, a migração de ledgers existentes e
uma transação com sistemas externos continuam gates separados. Produção
permanece NO-GO.

