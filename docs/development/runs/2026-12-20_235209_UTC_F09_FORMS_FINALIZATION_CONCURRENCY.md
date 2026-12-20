# F08/F09 — concorrência na finalização de formulários e anexos

- UTC 2026-12-20_235209_UTC; requisitos AXD-REQ-000004/000005.
- Central branch `integration/master-30-frentes`; base `fa0c6076acc8b3127df303965f6fadb14468a99c`; correção `6440103a74f1e5a30ed822b62930e1b852271e65`.
- Mobile consultado: `9bc548c46fa0902734a3f7d08b170f8765581216`. Main Central preservada em `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`. Sem merge/deploy.

## Falhas comprovadas

1. `formRepositoryDbAdapter.finalizeSubmission` atualizava por tenant/id/status in_progress sem verificar linha afetada. A segunda requisição concorrente podia anunciar sucesso mesmo com zero linhas e então tentar emitir auditoria e outbox duplicados.
2. O serviço verificava status antes de PUT externo, enquanto `createAttachment` inseria referência sem verificar o estado/tenant da submissão no momento da publicação. A finalização durante I/O permitia uma referência tardia.
3. A materialização da resposta utiliza os anexos persistidos no instante da leitura, mas o snapshot poderia ficar desatualizado quando novo anexo é publicado antes da finalização.

## Implementação

- Ambas operações adquirem `FOR UPDATE` na submissão do tenant. Não há lock durante I/O de upload. Finalização revalida in_progress, a lista ordenada de IDs de anexos persistidos (leituras bloqueantes), e exige exatamente uma linha afetada. O serviço encaminha snapshot obtido do banco, nunca do payload cliente. Quando há disputa, devolve conflito/recarregar em lugar de sucesso falso.
- Publicação de anexo revalida in_progress e tenant na transação com lock, rejeita revisão não suportada, não registra referência se o formulário foi finalizado. Sem mudança de schema ou contrato público.
- Tests unitários de snapshot, status, zero linhas, tenant e controles positivos. Novo workflow branch-only MySQL, com dados descartáveis e DB guard, roda script com duas conexões/pools; compara duas finalizações, pausa controlada no adapter de storage, alteração de snapshot e tenant errado.

## Evidência local

Node 24.24.0: parse TypeScript 8/8 PASS; YAML e condição de branch PASS. Probe que executa corpos reais do adapter com DB simulado: 8/8 verificações PASS, incluindo reprodução antiga de sucesso com zero linhas e inserção após finalização; novas negativas e caminhos positivos. Não equivale a MySQL real. Vitest e banco real no CI.

## CI

- [Qualidade anterior 50695128632](https://github.com/jeffaxe81/dispatch/actions/runs/50695128632) PASS integral reconfirmada, sem reexecução manual.
- [MySQL formulários 50697111990](https://github.com/jeffaxe81/dispatch/actions/runs/50697111990), [Qualidade 50697111908](https://github.com/jeffaxe81/dispatch/actions/runs/50697111908) novos workflows de push, PENDING na consulta inicial. Não são reexecuções dos SHAs aprovados.

## Limitações e próxima prioridade

Objeto enviado ao provedor antes de uma negativa de publicação pode continuar sem referência; não alegar limpeza garantida. Auditoria/evento de envio mantêm arquitetura pós-commit existente; apenas o vencedor os aciona, mas não se promete atomicidade entre esta transação e os efeitos subsequentes sob falha de infraestrutura. A proteção compara IDs append-only, não pressupõe adulteração do banco. Revalidação transacional de sessão/grants do módulo de formulários e reservas duráveis para seus anexos são frentes a avaliar separadamente. Provedor da instituição e gates externos não homologados; NO-GO produção.

### Atualização de evidências — CI do SHA 6440103
- [MySQL 8.4.13 — 50697111990/job 156437344212](https://github.com/jeffaxe81/dispatch/actions/runs/50697111990/job/156437344212): **PASS**, quatro cenários comprovados pelo log em 2026-12-20T23:52:19Z: duas instâncias do adapter com pools independentes contra o mesmo banco, finalização concorrente com um vencedor, uma rejeição, uma auditoria e um evento outbox; upload pausado durante I/O com finalização antes da publicação, sem linha de anexo nem auditoria; snapshot antigo negado e nova tentativa com IDs reais aprovada; tenant incorreto negado sem efeitos. O I/O do storage foi controlado no teste, não um provedor institucional real.
- [Qualidade — 50697111908](https://github.com/jeffaxe81/dispatch/actions/runs/50697111908): segurança, TypeScript, recuperação isolada e diagnóstico runner PASS; testes locais IN_PROGRESS na consulta, build e Docker PENDING. Não declarar qualidade integral até confirmação.
- Main reconfirmada em `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`; sem deploy, sem reexecução manual de homologações já aprovadas. Próxima frente: confirmar CI restante, revisar reservas/reconciliação durável de anexos e autorização transacional; manter NO-GO produção.
