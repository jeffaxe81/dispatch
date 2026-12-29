# Lote 1 — F284 endpoint autenticado e fila offline protegida (laboratório)

Data: 2026-12-28 21:20 BRT. Branch: `integration/master-30-frentes`. Commit: `ba1b1c88`. Escopo: pendências de integração da [aceitação laboratorial D8–D11](2026-12-28_LOTE1_F284_LAB_ACCEPTANCE_AND_RECEIPT.md) e da [errata v3](2026-12-28_F284_OFFLINE_QUEUE_CONTRACT_ERRATA.md). Nada foi promovido a produção.

## Servidor

`incidents.transitionDurable` registrado nos dois routers (`server/routers.ts` global e `server/tenantAwareAppRouter.ts` com tenant). A procedure legada `incidents.transition` permanece byte a byte no caminho de chamada (`return transitionIncident({ ...input, ... })`, verificado por teste estrutural).

O handler compartilhado `server/incidentTransitionDurableProcedure.ts`:
- valida entrada estrita (`z.object(...).strict()`): `commandId` UUID v4 minúsculo, `expectedStatusRevision` obrigatória, `expectedAssignedTeamId` obrigatória, `nextStatus` restrito a `em_atendimento`/`pausada`/`concluida` (`F284_LAB_POLICY.allowedNextStatuses`), campos extras (token, coordenadas) recusados;
- pré-checagem de permissão, equipe e revisão antes da transação; tenant derivado de `incident_tenant_scopes`, nunca do cliente;
- delega a `transitionIncidentDurableLab`, que mantém o gate laboratorial (`NODE_ENV=test`, `AXE_RUNTIME_ENV=homologation`, `AXE_R004_MYSQL_TESTS=true`, URL loopback `r004_test/dispatch_r004_homologacao` = `DATABASE_URL`) e reautoriza sob lock;
- mapeia `applied`/`replay` para `{ kind, ack: { id, status, statusRevision, assignedTeamId, responsibleAgentId, replayed } }` e colisão para `CONFLICT "Comando já utilizado com outro conteúdo."` sem detalhes do driver.

## Cliente

`client/src/lib/durableTransitionQueue.ts` (sem registro tRPC, sem rede própria):
- UUID gerado e **persistido antes** da primeira transmissão; sobrevive a encerramento/reinício;
- epoch não-credential por sessão (`dispatch.durable-transition-epoch.v1`); logout (`revoke`) deixa o marcador e impede reabrir a fila;
- troca de ator/empresa/equipe/epoch descarta a fila (`scope_changed`), na abertura e na reconexão (`revalidate`);
- TTL 15 min (`ttlMs 900000`), máximo 10 pendentes, só `incidents.transition`;
- confirmação manual obrigatória em cada envio (`confirmSend(id, true)`); item vai a `sent-unknown` até ACK;
- remoção só com ACK validado contra o comando original (id, status, `statusRevision = original + 1`);
- allowlist estrita de campos persistidos: sem token, credencial ou coordenadas; storage adulterado, de outro escopo ou indisponível falha fechado;
- storage é autoritativo entre abas/instâncias (`reload` antes de cada operação).

## Testes

| Cenário exigido | Onde | Resultado |
|---|---|---|
| Conectividade / reinício | `durableTransitionQueue.test.ts` | PASS local |
| Encerramento com item pendente | idem | PASS |
| Perda de resposta | idem | PASS (UUID mantido, aplicado uma vez) |
| Recuperação de ACK / replay | idem + R004 `AXD_F284_DURABLE_REPLAY_PASS` | PASS |
| Reenvio concorrente (duas instâncias) | idem; R004 HTTP real `AXD_F284_DURABLE_HTTP_ENDPOINT_PASS` | PASS |
| UUID divergente | idem (ACK divergente; hash divergente 409) | PASS |
| Rollback | `incidentTransitionCommand.test.ts` + R004 | PASS |
| Revogação | idem (epoch revogado) + R004 pós-revogação `expirada ou revogada` | PASS |
| Isolamento por empresa | idem (`scope_changed`) | PASS |
| Expiração e limite | idem | PASS |
| Confirmação manual | idem | PASS |
| Gate / validação / legado intacto | `incidentTransitionDurableProcedure.test.ts` | PASS |

## CI no SHA exato `ba1b1c88`

- [Qualidade 52415537083](https://github.com/jeffaxe81/dispatch/actions/runs/52415537083) SUCCESS: 465 arquivos de teste (5.222 testes locais; 2 falhas locais corrigidas antes do commit: expectativa da política e inventário tRPC 127→128).
- [R004 MySQL 8.4 52415537020](https://github.com/jeffaxe81/dispatch/actions/runs/52415537020) SUCCESS: 43/43, incluindo colisão HTTP concorrente real no `UNIQUE(command_id)` entre as duas instâncias, payload divergente 409, equipe divergente 409, status fora do escopo 400 e UUID inválido 400 sem escrita.
- [Incident cursor PWA 52415537009](https://github.com/jeffaxe81/dispatch/actions/runs/52415537009) e [Local auth session MySQL 52415537615](https://github.com/jeffaxe81/dispatch/actions/runs/52415537615) SUCCESS.
- [Scanners 52415537019](https://github.com/jeffaxe81/dispatch/actions/runs/52415537019) FAILURE esperado (ver [aceite #297](2026-12-28_LOTE1_297_SCANNER_ACCEPTANCE.md)).

## Classificação de maturidade

- Implementado e testado em laboratório: servidor e cliente acima.
- Homologado em MySQL 8.4 real (CI isolada R004): servidor.
- Emulador Android: pendente.
- Homologação física, institucional e operacional independente: pendente.
- Produção: **não promovida**. Recibos sem expurgo (24 h), D1–D7 pendentes. GLOBAL NO_GO.
