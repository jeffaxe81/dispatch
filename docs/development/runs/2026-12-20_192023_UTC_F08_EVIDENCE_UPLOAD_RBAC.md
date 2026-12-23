# F08/F09 — autorização transacional no upload de evidências

Execução UTC `2026-12-20_192023_UTC`, branch `integration/master-30-frentes`. Base `d0f725ab63a81815b8358c28c62d57dfb6c2bbbd`; código corrigido `415cfa0790ec7a1af06fd127164dde138a131523`; Mobile `9bc548c46fa0902734a3f7d08b170f8765581216` preservado.

## Causa e correção
O checkWriteBoundary de addIncidentEvidence bloqueava sessão revogada, equipe alterada/inativa, estado e tenant explícito. Não carregava permissões RBAC atuais, deixando sem revalidação alterações de grant sem revogação da sessão. Uma transação prévia não pode autorizar publicação depois de I/O. Reutilizados getLockedMutationPermission e assertMutationTarget na ordem ator → sessão → grants → ocorrência → equipe → organização/unidade. Consulta do tenant persistido obrigatória e comparação ao tenant da reserva mesmo sem seletor. Expiração reavaliada antes da publicação. Nenhum lock é mantido no PUT remoto. A fila de reconciliação existente não é excluída.

## Validação
- Alterações: server/dbLegacy.ts, scripts/security/storage-http-mysql-smoke.ts.
- Node 24, stripTypeScriptTypes + vm.SourceTextModule: PARSE_PASS 2/2. Releitura do SHA confirmou os dois arquivos completos. Não disponível MySQL/Docker no executor, portanto homologação depende do CI.
- Testes: ausência do grant e do vínculo de tenant antes do storage, upload gerenciado válido e cinco situações de mudança durante PUT com sessão válida e verificação de nenhuma evidência/evento/auditoria adicional.


## 2026-12-20 · F08/F09 — revalidação transacional do upload de evidências
[Relatório](runs/2026-12-20_192023_UTC_F08_EVIDENCE_UPLOAD_RBAC.md). AXD-REQ-000004. Qualidade anterior [50667843642/job 156344977201](https://github.com/jeffaxe81/dispatch/actions/runs/50667843642/job/156344977201) PASS 4.856/4.856, 436/436 suítes, TypeScript, segurança, build Docker e recuperação. Central funcional `415cfa0790ec7a1af06fd127164dde138a131523`: addIncidentEvidence revalidava sessão/equipe/ocorrência porém não os grants RBAC na reserva e publicação; corrigido getLockedMutationPermission (occurrences.view e fence QA da rota), tenant canônico obrigatório, retenção do tenant original, assertMutationTarget com unidade/organização ativa e expiração antes da inserção. Sem locks durante PUT externo. Bloqueios posteriores preservam cleanup_required; não publicam evidência, evento ou auditoria. Smoke HTTP/MySQL ampliado para ausência de grant/tenant, concessão dinâmica válida, revogação, mudança de escopo, expiração, organização desativada e transferência consistente de tenant durante PUT com sessão válida. Parse TypeScript local 2/2 PASS; homologação PENDING. CI [Sessões/Storage 50668758724](https://github.com/jeffaxe81/dispatch/actions/runs/50668758724), [Qualidade 50668758686](https://github.com/jeffaxe81/dispatch/actions/runs/50668758686), [R004 50668758743](https://github.com/jeffaxe81/dispatch/actions/runs/50668758743). Mobile preservado; próximo: conferir execução real, corrigir falha comprovada se houver, revisão do pós-I/O de download. NO-GO externo.


O commit exclusivamente documental usa skip ci para não interromper a execução no SHA funcional. Gates externos não foram alterados.
