# F284 — Errata técnica e parâmetros propostos (v3)
    
- Central `integration/master-30-frentes` · base `c2f46337c425945bd6b3a4048d8b66b8ee0ae31f`; main observado `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`.
- Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19`; sem alteração.
- Corrigenda do [contrato v2](2026-12-28_F284_OFFLINE_QUEUE_DURABLE_CONTRACT.md). O v2 permanece como registro histórico. Esta errata prevalece sobre as seções conflitantes, **não autoriza implementação** e não modifica runtime, schema, fila nem políticas existentes.
- Escopo: preparação de F284; GLOBAL NO_GO.

## 1. Achados verificáveis antes de implementar

1. A seção 5.3 do v2 usa UNIQUE(actor_user_id, command_id) e 5.2 procura pelo mesmo par, mas 5.6/7 exigem 409 se outro ator usar o mesmo UUID. A unicidade composta permite duas linhas com atores distintos. Corrigir o desenho: UUID v4 canônico em minúsculas (validar antes de tocar o banco), UNIQUE(command_id) durante a existência do recibo. Não assumir unicidade eterna após descarte, reset ou cascata. Manter identidade de ator, organização, ocorrência e equipe originais como metadados do recibo, e negar a divergência com conflito genérico sem expor dados de outro escopo. O ator nulo após SET NULL nunca confere com um ator autenticado.
2. A seção 5.2 sugere capturar uma violação de chave única após gravar a transição/evento/auditoria e devolver replay ou 409. Em uma corrida envolvendo ocorrências distintas, retornar normalmente do callback transacional pode confirmar as escritas do perdedor. **Nunca** absorver erro de inserção do recibo dentro da transação que fez a mutação. Propagar somente colisão identificada da chave de commandId, desfazer integralmente a transação; em nova transação, refazer autenticação/autorização e conferir o recibo vencedor; replay exato ou conflito. Erros não relacionados devem propagar. Deadlock/time-out: política limitada de retry, sem novo UUID e sem caminho que confirme efeitos parciais; teste de falha induzida deve comprovar rollback.
3. O código atual (`server/dbLegacy.ts:807-878`) já tem `expectedAssignedTeamId`, além de `expectedStatus` e `expectedStatusRevision`. O v2 omite essa pré-condição no hash. O hash canônico precisa incluir presença/valor das pré-condições aceitas, inclusive equipe esperada (ausente distinto de null), operação, incidente, próximo estado e nota normalizada; identidade/tenant/equipe são comparados separadamente a partir do servidor. Não confiar em escopo fornecido pelo cliente. Quando houver commandId, exigir revisão explícita; sem commandId, preservar contrato legado.
4. A checagem atual de `assertCanTransitionIncident`, escopo, equipe e propriedade precisa ser revisada separando autorização atual de validação da mudança de estado. Replay deve continuar impedindo acesso após perda de permissão, propriedade ou equipe, mas não pode ser recusado por CAS/status/formulário já aplicado se a autorização permanece. Nunca mover o recibo antes da autorização. Se a autorização atual não permitir acesso ao resultado, devolver a negação padrão, e não 200/409 revelador.
5. A fila existente não tem discriminador de sessão: `AgentOfflineScope` só contém userId, organizationId, teamId (`client/src/lib/agentOffline.ts`); `agentPendingTransitions.ts` possui TTL 15 min, limite 10 e confirmação manual. `dispatchSensitiveStorage.ts` limpa prefixos offline, mas tolera falha de storage; isso não prova proteção após falha de limpeza. Não estender persistência para sessão ou novas notas sem D11; garantir fail-closed, inclusive logout/revogação, mudança de usuário/tenant/equipe, storage indisponível e reinício. Qualquer identificador local de época de autenticação deve ser não credencial e não reutilizável como autenticação. Nunca armazenar JWT, token, senha ou coordenada.

## 2. Ordem de desenho proposta para laboratório (não executada)

- Reutilizar o CAS e preservar permissão, equipe e formulário de conclusão. Primeira aplicação: autorização no write boundary, lock da ocorrência, lookup do UUID global, confronto de escopo, validação CAS e pré-condições, update + evento + auditoria + recibo na mesma transação. Nenhuma mutação em replay.
- Colisão concorrente entre recursos diferentes: rollback integral do perdedor antes de qualquer leitura/reconciliação nova, sem confirmação parcial. Não retornar sucesso de um comando sem o ACK original do recibo confirmado.
- TTL do cliente é limite local, não autenticação nem política confiável de retenção no servidor. Reenvio só por confirmação explícita, após sessão/escopo revalidados e sem reaproveitar pendências expiradas ou de outra sessão. Em `sent-unknown`, conservar UUID; não inferir sucesso por estado coincidente. Sem confirmação manual não emitir chamada de mutação, mesmo depois de reinício.
- O ACK deve conter revisão/estado originais e apenas campos já autorizados pelo contrato da API. A fila remove somente o item ainda atual após ACK validado. Não inferir que o usuário recebeu o ACK a partir da persistência do recibo.
- Não adicionar expurgo, job, migração produtiva ou alteração de contrato Mobile neste passo. Tipos de resposta e consumidores precisam de teste antes de implementação.

## 3. Proposta de decisão D8–D11 (aguarda aprovação explícita)

| ID | Recomendação restrita a laboratório, com dados sintéticos | Estado |
|---|---|---|
| D8 | Janela conceitual de recibo de 24 h (maior que 2 × 15 min + folga); nenhum expurgo, inclusive nesta fase. Retenção/eliminação efetiva em produção depende de operação, segurança e infraestrutura | PENDING |
| D9 | Preservar TTL atual de 15 min e limite de 10; recusar novo envio offline expirado | PENDING |
| D10 | Somente incidents.transition; respondToAssignment, GPS, evidências, formulário e integração externa excluídos | PENDING |
| D11 | UUID e metadados mínimos, sem novo conteúdo livre, segredos, tokens ou coordenadas, com isolamento e revalidação de sessão/escopo. Se armazenamento protegido/limpeza/revalidação não forem verificáveis, recusar persistência/reenvio. Aprovação de segurança da solução real independente | PENDING |

Recibos com IDs de atores/ocorrências e hash de payload são metadados potencialmente identificáveis: tratá-los como dados operacionais protegidos, não afirmar anonimização. Não inferir aceite de D8–D11 por pedido genérico de continuidade.

## 4. Matriz adicional de aceite (PENDING — sem execução)

| Cenário | Resultado obrigatório |
|---|---|
| Dois atores autorizados, UUID igual e ocorrências distintas, duas instâncias MySQL 8.4 | Um único comando aplicado; outro 409 genérico; nenhum update/evento/auditoria perdedor |
| Dois tenants com acesso apenas aos próprios recursos, UUID igual | Sem resultado de terceiro ou metadados externos; colisão genérica, sem escrita perdedora |
| Colisão após update antes do recibo, ou falha forçada ao inserir recibo | Rollback integral da transição, revisão, evento, auditoria; retry controlado |
| Replay com UUID igual mas equipe esperada ausente/null/diferente | Hash/escopo divergente; 409 sem escrita, quando autorizado |
| Replay exato após transição posterior, ainda autorizado | ACK da revisão/estado originais; zero novos efeitos |
| Replay após perda de propriedade/equipe/permissão/revogação | Negação sem conteúdo do recibo e sem escrita |
| Restart com ACK desconhecido, sessão válida x trocada x expirada | UUID preservado somente com proteção verificada; confirmação manual, sem reenvio na sessão errada; expiração bloqueia |
| Falha de persistência/limpeza do navegador | Não reativar fila de sessão anterior, não perder silenciosamente identificação de tentativa incerta |
| Comando legado sem UUID | Testes R004 anteriores preservados; não reabrir #326 sem regressão |
| Migração descartável, reset e exclusão de ocorrência | Integridade FK e comportamento de exclusão; sem expurgo ou atividade produtiva |

## 5. Evidência desta revisão

Inspeção estática da v2 e código no SHA acima: `server/dbLegacy.ts:807-878`, `client/src/lib/agentOffline.ts`, `client/src/lib/agentPendingTransitions.ts` e `client/src/lib/dispatchSensitiveStorage.ts`. CI [Qualidade 52391490139](https://github.com/jeffaxe81/dispatch/actions/runs/52391490139): três jobs concluídos com sucesso (runner, instalação/testes/build e imagem de recuperação); proposta R7 SKIPPED. [Scanners 52391490354](https://github.com/jeffaxe81/dispatch/actions/runs/52391490354): Semgrep, Checkov e Gitleaks FAIL; não suprimir nem confundir com vulnerabilidade comprovada em cada sinal. Não repetidos F281 3/3, F282 39/39, F283 7/7 já comprovados em laboratório. Nenhum teste de runtime F284 executado; não havia checkout de projeto nem MySQL local disponível na sessão. #266/#297 permanecem abertas; #273 adiada, #326 não reabrir, GLOBAL NO_GO; sem merge, deploy ou expurgo. Próximo: aprovação explícita das decisões e implementação incremental com testes reais, antes de homologação independente F285.
