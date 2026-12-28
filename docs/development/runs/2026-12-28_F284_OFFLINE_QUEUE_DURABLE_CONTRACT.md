# F284 — Contrato da fila offline durável

- UTC: 2026-12-28; Central `integration/master-30-frentes`.
- Requisito **independente** da #326 (encerrada: reconciliação manual de pendências, sem replay automático) e da #320 (identidade da pendência offline). Este documento define contrato antes de qualquer implementação.
- Nada implementado nesta entrega: sem persistência de credenciais, tokens ou coordenadas; sem envio automático; sem alteração de runtime.
- GLOBAL NO_GO.

## 1. Situação atual (ancorada no código)

`client/src/lib/agentPendingTransitions.ts` guarda até 10 pendências de mudança de situação (`id`, `incidentId`, `code`, `expectedStatus`, `expectedStatusRevision`, `expectedResponsibleAgentId`, `nextStatus`, `note`, `createdAt`) em armazenamento do navegador por chave escopada (`agentOfflineKey`), com TTL `AGENT_OFFLINE_TTL_MS`. O envio é **sempre manual** e passa por reconciliação (`agentOfflineReconcile.ts`) que compara ocorrência, revisão, responsável e estado do servidor antes de liberar. `dispatchSensitiveStorage.ts` limita o que pode ir para armazenamento do dispositivo.

O que **não** existe hoje e este contrato cobre: identidade criptográfica estável por comando sobreviver a restart, confirmação durável após perda de resposta, revalidação de sessão/organização/equipe a cada reenvio e definição de operações elegíveis além de transição de situação.

## 2. Operações elegíveis (proposta)

| Operação | Elegível? | Justificativa | Condição |
|---|---|---|---|
| Transição de situação do agente (`incidents.transition`) | sim | já tem CAS por `expectedStatusRevision` e reconciliação | mesma ocorrência, mesma sessão, mesma organização/equipe |
| Aceitar/recusar atribuição (`incidents.respondToAssignment`) | avaliar | decisão operacional sensível a tempo | só com TTL curto e revalidação de atribuição vigente |
| GPS (`teams.recordLocation`) | **não** | coordenada sem aprovação específica; já existe captura sequenciada com janela de frescor no Mobile | fora do escopo até aprovação |
| Evidência, foto, formulário, integração externa | não | efeitos irreversíveis e tamanho | fora do escopo |
| Login, troca de senha, qualquer segredo | **nunca** | credencial | proibido por regra |

## 3. Contrato do comando

```
QueuedCommand {
  commandId: UUIDv4            // gerado uma vez no enfileiramento; nunca regenerado em reenvio
  operation: "incident.transition"
  targetId: incidentId
  payload: { expectedStatus, nextStatus, expectedStatusRevision, note }
  scope: { organizationId, teamId, userId }   // assinado pelo enfileiramento, revalidado no reenvio
  createdAt, expiresAt
  attemptCount, lastAttemptAt, lastOutcome
}
```

Regras:

1. **Identidade imutável.** `commandId` é criado no enfileiramento e enviado em cada tentativa. O servidor trata o mesmo `commandId` com o mesmo payload como reenvio idempotente e com payload diferente como conflito (`409`).
2. **Sem segredo no comando.** O comando não contém cookie, token, senha nem coordenada. A autenticação é a sessão corrente do agente no momento do reenvio.
3. **Revisão esperada, não "última".** O comando guarda `expectedStatusRevision` capturada na leitura. Sem CAS, o comando não é elegível.
4. **TTL.** Prazo curto definido por operação (a decidir pelo responsável operacional). Depois de `expiresAt`, o comando não é reenviado: vira `expired` e é reconciliado como conflito local.
5. **Armazenamento protegido.** Somente campos acima, por escopo (`organizationId:userId`), cifrado se o dispositivo suportar; remoção ao sair da conta e em revogação. `dispatchSensitiveStorage` deve cobrir o novo formato.

## 4. Fluxo de reenvio

1. Conexão volta → revalidar sessão (`auth.me`), organização ativa, equipe e permissão; qualquer divergência → `conflict`, sem envio.
2. Ler estado do servidor e comparar com `expectedStatusRevision`, responsável e status → conflito/ABA → `conflict`, sem envio.
3. Enviar o comando com `commandId`. Resultado:
   - `200` com o mesmo `commandId` → `applied`; remover somente este comando (regra #320).
   - `200` de um reenvio anterior já aplicado (servidor reconhece `commandId`) → `applied` também.
   - `409` revisão/estado/aba → `conflict`, preservar nota, não reenviar cegamente.
   - `401/403` → sessão/escopo: não reenviar; pedir nova autenticação.
   - Rede caiu depois do envio → manter comando; próximo ciclo repete com o mesmo `commandId`.
4. Restart do app/webview → comando persiste com `commandId`; a primeira tentativa após restart segue os passos 1–3.

## 5. Requisito de servidor (para implementação futura)

Para idempotência do `commandId`, `incidents.transition` precisa aceitar o `commandId` e registrar recibo durável (tabela por `commandId`, `userId`, `incidentId`, hash do payload, resultado, tempo). Recibo com payload diferente → `409`. Sem recibo durável não há "confirmação durável": o cliente apenas evita duplicidade por CAS, que falha se o estado voltar ao mesmo (ABA já coberto, mas não a duplicidade de eventos).

## 6. Cenários de teste obrigatórios (antes de aceite)

| Cenário | Resultado esperado |
|---|---|
| Perda de ACK após `200` | reenvio com mesmo `commandId` não cria segundo evento |
| Restart entre envio e ACK | comando continua; mesmo `commandId` |
| Sessão revogada | sem envio; `401`; comando preservado ou descartado por política |
| Troca de equipe/organização | sem envio; `conflict` |
| Redistribuição (ABA de responsável) | `conflict`; nota preservada |
| Expiração de TTL | `expired`; sem envio |
| Duplicação (duas abas) | um `applied`, outro reconcilia e remove |
| Payload adulterado no armazenamento | `409` de recibo ou conflito local; nunca aplica |

## 7. Estado

F284: contrato **definido**, implementação **pendente**, bloqueada por aprovação operacional de operações elegíveis, TTL e, se exigida, aprovação de armazenamento no dispositivo. Nenhum código de fila, servidor ou Mobile foi alterado. #326 permanece encerrada e não é reaberta por este documento. GLOBAL NO_GO.
