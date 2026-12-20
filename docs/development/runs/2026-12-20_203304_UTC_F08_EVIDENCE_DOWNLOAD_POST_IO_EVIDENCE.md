# Evidência verificada — download F08


### F08 — homologação pós-I/O de download (2026-12-20_203304_UTC)
- Central funcional `c2f7124073fb84b09e16cea1afc315a2285a0799`. [Sessões/Storage HTTP 50676212896/job 156371241133](https://github.com/jeffaxe81/dispatch/actions/runs/50676212896/job/156371241133): PASS integral em MySQL 8.4.13. Log confirma: pós-GET sessão, grants, escopo, expiração, tenant ativo, equipe da ocorrência, tenant original, referência e integridade revalidados, sem anexo/bytes na negativa. Controles positivos e restauração PASS.
- [R004 50676212752/job 156371240783](https://github.com/jeffaxe81/dispatch/actions/runs/50676212752/job/156371240783): PASS, 36/36, MySQL 8.4.13; marcador do par Central `c2f7124073fb84b09e16cea1afc315a2285a0799` / Mobile `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756` (pin do workflow).
- [Qualidade 50676212780/job 156371241280](https://github.com/jeffaxe81/dispatch/actions/runs/50676212780/job/156371241280): PENDING (job in_progress; Verificar TypeScript: success; Executar testes locais: in_progress; Gerar build: pending; Validar empacotamento Docker: pending). Diagnóstico/recuperação PASS.
- Sem repetição manual de homologação anterior; CI automático do novo SHA. Sem alteração Mobile, main ou produção. NO-GO externo.
- Próximo: confirmar qualidade final caso pendente. Revisar foto de perfil apenas se houver falha comprovada de autorização após E/S; manter gates externos e rastreabilidade.

Adendo imutável. Commit documental [skip ci] para não reiniciar a homologação funcional.
