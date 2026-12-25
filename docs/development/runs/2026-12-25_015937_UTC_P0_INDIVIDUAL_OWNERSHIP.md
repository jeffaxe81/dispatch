# P0 — Posse individual de atendimento: primeira entrega

Data UTC: 2026-12-25 01:59:37. Branch integration/master-30-frentes, Central baseline addfd1ca6e7e07d9726781bd15477d87eaea9949. Commit funcional c79729cb933d63c6d7f32891a74c23ddae46822e. Mobile não alterado. Produção NO_GO.

## Reconciliação
GPS do lote anterior: CI original [51704102683](https://github.com/jeffaxe81/dispatch/actions/runs/51704102683) CANCELLED, CI sucessora no HEAD documental [51704277295](https://github.com/jeffaxe81/dispatch/actions/runs/51704277295) SUCCESS; as fontes GPS são as mesmas. Não equivale a homologação física.

## Implementação
- Migração aditiva 0038: incidents.responsible_agent_id, nullable, FK users sem exclusão em cascata. Nenhum backfill ou alteração de registros antigos. Aplicação da migração somente em ambiente isolado via CI. Deve preceder rollout futuro do runtime; rollback de versão preserva coluna/dados, sem aplicar DDL destrutivo.
- respondToAssignment deriva titular exclusivamente do ator autenticado sob os locks de ator, sessão, escopo, incidente e equipe já existentes; aceite persiste titular e statusRevision na mesma transação dos eventos e audit_logs; recusa e novo despacho limpam a posse. Repetição com outro dono retorna CONFLICT após revalidação do escopo. Não adicionar identificador de responsável ao payload de mutação.
- transitionIncident / assertCanTransitionIncident e assertCanAddIncidentEvidence rejeitam agente diferente do titular, inclusive na rechecagem do upload; primeira transição autorizada de agente em registro antigo sem titular assume explicitamente no servidor; supervisão/administrador preservam os grants existentes; retorno do estado para fila libera titular. Estado concluído não inventa nova posse; titular histórico é mantido quando existente. Não mudar regras de equipe, estado, revisão ou formulários.
- snapshotIncident inclui titular antes/depois; AgentPage sinaliza titular por ID ou Você, mostra conflito, não exibe controles operacionais/evidência/GPS do atendimento de outro titular; botão de aceite existente preservado por compatibilidade.
- Quatro testes unitários de autorização adicionados; R004 adiciona corrida de duas identidades da mesma equipe em dois processos HTTPS, verifica 200/409, responsável persistido, 403 para transição pelo perdedor, 200 pelo vencedor e uma auditoria de aceite/evento de transição. São testes programados, não resultado executado.

## Validação
Node 24.24.0: stripTypeScriptTypes + node --check nas fontes .ts modificadas PASS; journal JSON parse PASS. TSX, typecheck completo, Vitest, build, migração real e teste de corrida ainda PENDING. Sem dependências/clone completo local. CI do commit (coleta inicial):
- [R004 MySQL isolated homologation — 51705788936](https://github.com/jeffaxe81/dispatch/actions/runs/51705788936): QUEUED
- [Work shift MySQL 8.4 homologation (isolated) — 51705788967](https://github.com/jeffaxe81/dispatch/actions/runs/51705788967): QUEUED
- [Native mobile auth MySQL 8.4 smoke (isolated) — 51705788996](https://github.com/jeffaxe81/dispatch/actions/runs/51705788996): QUEUED
- [Local auth session MySQL 8.4 smoke (isolated) — 51705788964](https://github.com/jeffaxe81/dispatch/actions/runs/51705788964): QUEUED
- [Qualidade — 51705789042](https://github.com/jeffaxe81/dispatch/actions/runs/51705789042): QUEUED
- [Forms submission concurrency MySQL 8.4 (isolated) — 51705789076](https://github.com/jeffaxe81/dispatch/actions/runs/51705789076): QUEUED
- [Incident cursor PWA HTTPS isolated homologation (#265) — 51705789014](https://github.com/jeffaxe81/dispatch/actions/runs/51705789014): QUEUED

## Delimitação
Posse individual P0 PARCIAL. O aceite funciona como tomada inicial; não foi implementado endpoint de devolver atendimento/redistribuir titular individual sem retornar o estado operacional, ação explícita de assumir legado, expiração de posse, apresentação de nome, adaptação Mobile ou cobertura integral de formulários e demais operações. Não alteramos a semântica preexistente da transição direta de status para aceita; a posse é registrada também nessa via, mas a consistência da linha de atribuição nessa via requer revisão específica. O campo recém-adicionado não substitui escopo e sessão; não autoriza produção. Próxima etapa: confirmar CIs e falhas concretas, completar devolução e redistribuição transacional com revisão e grants, estender UI Mobile, testar todos os limites de escrita. Depois fila offline durável com receipt idempotente.
