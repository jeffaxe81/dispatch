# F284 — Contrato da fila offline durável (v2, revisado)

- UTC: 2026-12-28; Central `integration/master-30-frentes`; base da revisão `624957e2`. Mobile não alterado (`33414e4`).
- Requisito **independente** da #326 (encerrada) e da #320. Contrato antes de qualquer implementação: nada implementado, sem persistir credenciais, tokens ou coordenadas, sem envio automático, sem alteração de runtime.
- Versão 1 deste contrato (`3f9455da`…`624957e2`) foi revisada contra o código. Mudanças estão na seção 1; a especificação executável está na seção 5.
- GLOBAL NO_GO.

## 1. O que a revisão corrigiu

| # | Contrato v1 | Achado no código | Correção v2 |
|---|---|---|---|
| R1 | "o cliente apenas evita duplicidade por CAS" | O CAS **impede** duplicidade: `transitionIncident` (`server/dbLegacy.ts:842`) chama `assertExpectedIncidentStatusRevision` e o R004 prova que o reenvio idêntico após resposta perdida recebe **409** (`server/r004SessionRevocation.integration.test.ts`, "Retry after a lost response"). O problema real é o oposto: depois de um ACK perdido o cliente recebe 409 e trata como **conflito falso**, embora a transição tenha sido aplicada | O recibo durável distingue "aplicado, ACK perdido" (replay 200) de conflito real (409) |
| R2 | resposta do replay não definida | `transitionIncident` devolve a linha atual da ocorrência. O Mobile exige em `requireIncidentMutationAck` (`src/lib/api.ts:185`) `id`, `status === nextStatus` e `statusRevision === expected + 1`. Se outra transição ocorrer depois, a linha atual tem `revision + 2` e o Mobile rejeita com `INCIDENT_UNCONFIRMED` | O recibo grava o **resultado aplicado** e o replay devolve esse resultado, não a linha atual |
| R3 | `commandId` "gerado uma vez" | O `id` atual da pendência não é UUID: `pt-<incidentId>-<revision>-<createdAt>-<seq>` com contador em memória (reinicia no reload → colisão possível) e ids legados `legacy-…` | `commandId` novo, `crypto.randomUUID()` (UUID v4), criado no enfileiramento; ids `pt-…`/`legacy-…` nunca são enviados como `commandId` |
| R4 | `scope` "assinado pelo enfileiramento" | Não existe assinatura; escopo vem da sessão do servidor (`tenantFor(ctx)` + `x-organization-id`), não do cliente | O cliente grava o escopo para revalidação local; o servidor usa somente a sessão corrente e o header de tenant |
| R5 | ordem do reenvio não definida | A autorização roda dentro da transação (`assertOperationalSessionAtWriteBoundary`, `lockMutationPermission`, `assertMutationTarget`) antes do CAS e do gate de formulários de conclusão | Ordem fixa: autorização → lock da ocorrência → **recibo** → CAS/formulários/escrita. Replay após logout é negado, não confirmado |
| R6 | recibo "tabela por commandId, userId, incidentId…" | Existem precedentes de recibo no projeto: `workflow_event_receipts` (único por tenant+evento, `drizzle/0013`) e outbox com `idempotency_key` (`drizzle/0018`) | DDL concreto na seção 5.3, migration aditiva `0040` (última atual: `0039`) |
| R7 | nota não mencionada no recibo | `note` é texto operacional livre (3–1000 caracteres) | O recibo guarda só o hash do payload; nenhum texto livre é duplicado |

Confirmado ainda na revisão, sem mudança: `transitionIncident` pode atribuir responsabilidade no primeiro avanço do agente (`responsibleAgentId = liveActor.id` quando nulo) — o replay não escreve, então não reassume; o `resetSolutionOperationalData` e a exclusão permanente apagam `incidents` (`dbLegacy.ts:757` e `:583`) — o recibo precisa de FK com `CASCADE`.

## 2. Situação atual

`client/src/lib/agentPendingTransitions.ts` guarda até 10 pendências (`id`, `incidentId`, `code`, `expectedStatus`, `expectedStatusRevision`, `expectedResponsibleAgentId`, `nextStatus`, `note`, `createdAt`) por escopo, com TTL `AGENT_OFFLINE_TTL_MS` de 15 min e reconciliação (`agentOfflineReconcile.ts`) que compara ocorrência, código, revisão, responsável e estado. `AgentPage.tsx` envia só após conferir a mesma entrada (#320) e invalida consultas; não valida o conteúdo do retorno. O Mobile envia direto (sem fila) e valida o ack estritamente. `dispatchSensitiveStorage.ts` limpa só os prefixos `dispatch.offline.*` e `dispatch.kanban.views.v1.*`.

## 3. Operações elegíveis

| Operação | Elegível | Condição |
|---|---|---|
| `incidents.transition` (Central web) | **sim, primeiro alvo** | mesmo incidente, sessão, organização e equipe; `expectedStatusRevision` obrigatório |
| `incidents.respondToAssignment` | fora desta fase | tem o mesmo conflito falso (CAS por revisão); exige decisão operacional de TTL curto — decisão D10 |
| `teams.recordLocation` | **não** | coordenada sem aprovação; já existe captura sequenciada |
| Evidência, foto, formulário, integração externa | não | efeitos irreversíveis/tamanho |
| Login, senha, qualquer segredo | **nunca** | credencial |

## 4. Contrato do comando (v2)

```
QueuedCommand {
  commandId: string            // crypto.randomUUID(), UUID v4, imutável por comando
  operation: "incident.transition"
  incidentId: number
  payload: { expectedStatus, nextStatus, expectedStatusRevision, note } // note já com trim
  localScope: { organizationId, teamId, userId }  // só para revalidação local
  createdAt, expiresAt         // expiresAt = createdAt + TTL (decisão D9)
  attemptCount, lastAttemptAt, lastOutcome
}
```

Regras: identidade imutável (mesmo `commandId` + mesmo payload = reenvio; payload diferente = 409); sem segredo nem coordenada no comando; `expectedStatusRevision` obrigatório (sem CAS o comando não é elegível); TTL só no cliente (o servidor não confia em relógio do cliente); armazenamento por escopo, removido no logout e na revogação.

## 5. Requisitos do recibo durável de `commandId`

### 5.1 Entrada da API

`incidents.transition.input` ganha `commandId?: z.string().regex(UUID_V4)` — opcional para compatibilidade: sem `commandId`, o comportamento atual (200/409 do R004) não muda.

### 5.2 Ordem obrigatória dentro de `transitionIncident`

1. Lock do ator e da sessão; `assertOperationalSessionAtWriteBoundary`; permissão (`occurrences.transition` ou `occurrences.close`); ator (existentes).
2. Lock da ocorrência `FOR UPDATE`; tenant, equipe e `assertMutationTarget` (existentes).
3. **Novo:** se `commandId` presente, ler recibo por `(actor_user_id, command_id)` na mesma transação:
   - existe e `organization_id`, `incident_id` e `payload_hash` conferem → **replay**: devolver 5.5 sem nenhuma escrita, sem gate de formulários, sem evento, sem auditoria;
   - existe e algo diverge → 409 `"Comando já utilizado com outro conteúdo."`;
   - não existe → seguir.
4. ABA/CAS, equipe esperada, gate de formulários de conclusão (F030), update com `statusRevision + 1`, `incident_events`, `audit_logs` (existentes).
5. **Novo:** inserir o recibo na mesma transação, com o resultado aplicado. Se a inserção violar a chave única (corrida entre duas requisições idênticas), reler o recibo e devolver replay ou 409 — nunca erro 500.

Ordem de locks: ator → sessão → escopo → ocorrência → recibo. Duas requisições idênticas concorrentes ficam serializadas no lock da ocorrência, então a segunda já lê o recibo.

### 5.3 Tabela (migration aditiva `0040`)

```sql
CREATE TABLE `incident_transition_command_receipts` (
  `id` int AUTO_INCREMENT NOT NULL,
  `actor_user_id` int NULL,
  `command_id` char(36) NOT NULL,
  `organization_id` int NOT NULL,
  `incident_id` int NOT NULL,
  `payload_hash` char(64) NOT NULL,
  `result_status` enum('triagem','aguardando_despacho','despachada','aceita',
    'em_atendimento','pausada','concluida','cancelada') NOT NULL,
  `result_status_revision` int NOT NULL,
  `result_responsible_agent_id` int NULL,
  `applied_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `incident_transition_receipt_actor_command_uq` (`actor_user_id`, `command_id`),
  KEY `incident_transition_receipt_incident_idx` (`incident_id`),
  KEY `incident_transition_receipt_applied_idx` (`applied_at`),
  CONSTRAINT `incident_transition_receipt_incident_fk`
    FOREIGN KEY (`incident_id`) REFERENCES `incidents` (`id`) ON DELETE CASCADE,
  CONSTRAINT `incident_transition_receipt_actor_fk`
    FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
);
```

Justificativa: PK técnica + unicidade por ator (o ator não pode entrar na PK porque `SET NULL` no reset/exclusão de usuário quebraria a PK); `CASCADE` da ocorrência mantém `resetSolutionOperationalData` e a exclusão permanente funcionando; `applied_at` indexado para expurgo. Sem `note`, sem coordenada, sem token.

### 5.4 Hash do payload

Calculado no servidor depois do zod, nunca recebido do cliente: `sha256` de JSON canônico `{"expectedStatus":…|null,"expectedStatusRevision":…|null,"incidentId":…,"nextStatus":…,"note":"<trimmed>"}`, no mesmo espírito de `gpsCapturePayloadHash` (`server/teamLocationCapture.ts`). Mudança de qualquer campo, inclusive nota, muda o hash → 409.

### 5.5 Resposta do replay

Contrato de saída explícito (união de tipos no router, sem mentir o tipo):

```
TransitionReplayAck { id: incidentId, status: result_status,
  statusRevision: result_status_revision,
  responsibleAgentId: result_responsible_agent_id, replayed: true }
```

Consumidores: o Mobile aceita (`id`, `status`, `statusRevision = expected + 1` do recibo); a Central ignora o conteúdo e só invalida consultas; nenhum outro campo pode ser exigido no replay. A resposta da primeira aplicação continua sendo a linha completa da ocorrência, sem `replayed`.

### 5.6 Regras de recusa

| Situação | Resposta | Escrita |
|---|---|---|
| Replay exato (org, incidente, hash iguais) | 200 replay ack | nenhuma |
| Mesmo `commandId` com outro payload/ocorrência/organização | 409 | nenhuma |
| Mesmo `commandId` de outro ator | 409 (nunca replay de terceiros) | nenhuma |
| Sessão revogada/expirada, sem permissão, outro tenant, equipe divergente | 401/403 como hoje | nenhuma |
| Ocorrência apagada (recibo em cascata já não existe) | 404 | nenhuma |
| CAS falha sem recibo | 409 (atual) | nenhuma |
| `commandId` malformado | 400 | nenhuma |

Replay não gera evento nem auditoria: é a mesma decisão de negócio já registrada.

### 5.7 Retenção e expurgo

Recibos são metadados operacionais sem dado pessoal (sem nota, sem coordenada). Retenção mínima proposta: ≥ 2 × TTL do cliente mais folga de sincronização de relógio (decisão D8, responsável operacional). Expurgo por `applied_at` em lotes, só depois da aprovação D8; até lá nada é apagado.

## 6. Fluxo de reenvio (cliente)

1. Sem conexão validada → não envia. Com conexão: `auth.me`, seleção de organização e equipe local conferem com `localScope`; divergência → `conflict`.
2. Ler despachos (`incidents.list`) e reconciliar com `expectedStatusRevision`, responsável e status → conflito/ABA → `conflict` **sem envio**. Exceção única: se o último `lastOutcome` for `sent-unknown` (ACK perdido) para o mesmo `commandId`, o cliente pode reenviar **antes** da reconciliação, porque é justamente o caso do replay; se ainda assim receber 409, segue para `conflict`.
3. Enviar com `commandId`. Resultado: 200 (linha ou replay ack) → `applied`, remover só esta entrada (#320); 409 → `conflict`, nota preservada; 401/403 → sessão, não reenviar; rede caiu → `sent-unknown`, manter o `commandId`.
4. Restart → comando persiste com o mesmo `commandId`; passos 1–3.

## 7. Cenários de teste obrigatórios (servidor, R004 com MySQL 8.4 e dois processos HTTP)

| Cenário | Esperado |
|---|---|
| Mesmo `commandId` + payload reenviado a outra instância | 200 replay ack; 1 evento `status_changed`, 1 auditoria, 1 recibo |
| Mesmo `commandId` após outra transição ter ocorrido | 200 replay ack com revisão **original** (não a atual) |
| Mesmo `commandId`, nota alterada | 409; sem escrita |
| Mesmo `commandId`, outro incidente ou outro tenant | 409; sem escrita |
| Mesmo `commandId`, outro usuário | 409; sem escrita |
| Duas requisições idênticas simultâneas (duas instâncias) | ambas 200, uma linha nova, um recibo (sem 500 por chave duplicada) |
| Replay depois de logout/revogação | 401/403; sem escrita |
| Replay de transição para `concluida` sem formulários obrigatórios preenchidos | a primeira tentativa falha 412 sem recibo; a segunda com formulário preenchido aplica; replay posterior 200 |
| Sem `commandId` | comportamento atual inalterado (409 no reenvio idempotente) |
| Recibo após exclusão permanente/reset | recibo removido em cascata; reenvio com `commandId` → 404 |
| `resetSolutionOperationalData` | não falha por FK (cascata) |

## 8. Decisões pendentes (externas)

| # | Decisão | Responsável sugerido |
|---|---|---|
| D8 | Retenção de recibos e janela de expurgo | Operação + infraestrutura |
| D9 | TTL por operação (hoje 15 min no cliente) | Operação |
| D10 | `respondToAssignment` na fila (sim/não, TTL) | Operação |
| D11 | Aprovação de armazenamento do `commandId` no dispositivo (é identificador não sensível, mas a fila é considerada sensível pelo `dispatchSensitiveStorage`) | Segurança |

## 9. Estado

F284: contrato **v2 revisado e pronto para implementação** depois de D8–D11; nenhum código alterado. #326 permanece encerrada e não é reaberta por este documento. #266/#297 abertas; GLOBAL NO_GO.
