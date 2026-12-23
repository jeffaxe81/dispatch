# Evidência de homologação F08 — foto privada


### F08 — homologação da foto privada (2026-12-20_211740_UTC)
- SHA funcional `8a326d795c2abe70e5e76c017718e78c66e7d49a`. [Sessões/Storage HTTP 50680871196/job 156385935031](https://github.com/jeffaxe81/dispatch/actions/runs/50680871196/job/156385935031): PASS integral em MySQL 8.4.13. Log confirma GET/HEAD inline, negativas anônimo/terceiro/duplicado antes de I/O; revalidação pós-GET de sessão, conta, referência e MIME, bloqueio de bytes/MIME impróprios. Inclui alteração de chave, versão, duplicidade e revogação durante GET, sem revelar URL assinada. Controle positivo e restauração PASS.
- [R004 50680871869/job 156385936064](https://github.com/jeffaxe81/dispatch/actions/runs/50680871869/job/156385936064): PASS 36/36, MySQL 8.4.13, marcador Central `8a326d795c2abe70e5e76c017718e78c66e7d49a` / pin Mobile `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756`.
- [Qualidade 50680871162/job 156385935119](https://github.com/jeffaxe81/dispatch/actions/runs/50680871162/job/156385935119): PENDING (job in_progress; Verificar TypeScript: success; Executar testes locais: success; Gerar build: success; Validar empacotamento Docker: in_progress). Diagnóstico/recuperação PASS.
- Fotos não têm digest imutável; formato/MIME/tamanho validados, não integridade criptográfica. Sem locks durante I/O; autorização antes da entrega. Logo público preservado. CI automático do código novo, sem repetição manual de aprovados. Sem alterar Mobile, main ou produção; NO-GO externo.
- Próximo: confirmar qualidade e revisar a validação de origens/redirecionamentos presign/PUT de uploads privados, apenas falhas comprovadas. Não reexecutar lotes aprovados.

Adendo imutável. Commit documental [skip ci] para preservar a execução do SHA funcional.
