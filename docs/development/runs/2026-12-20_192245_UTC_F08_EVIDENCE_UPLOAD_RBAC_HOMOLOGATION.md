# Evidência de homologação F08 — upload RBAC


### F08 — homologação do upload RBAC (2026-12-20_192245_UTC)

- SHA funcional: `415cfa0790ec7a1af06fd127164dde138a131523`.
- [Sessões/Storage HTTP 50668758724](https://github.com/jeffaxe81/dispatch/actions/runs/50668758724), job 156347769350: PASS em MySQL 8.4.13. Log confirma bloqueios antes da reserva e publicação por grant, equipe, expiração, organização ativa e tenant original; apenas reconciliação preservada nas negativas (sem evidência/evento/auditoria).
- [R004 50668758743](https://github.com/jeffaxe81/dispatch/actions/runs/50668758743), job 156347769089: PASS, 36/36 testes; marcador de par Central `415cfa0790ec7a1af06fd127164dde138a131523` / Mobile `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756` (SHA usado pelo workflow, não declaração do HEAD Mobile).
- [Qualidade 50668758686](https://github.com/jeffaxe81/dispatch/actions/runs/50668758686), job 156347769298: instalação, segurança, TypeScript e testes locais PASS; build e empacotamento Docker ainda não concluídos na consulta. Runner e recuperação PASS. Não declarar aprovação integral antes da conclusão.
- Parse local TypeScript executado; integração real comprovada no CI, não em banco local. Sem alterações Mobile, main ou produção. NO-GO externo permanece.
- Próximo: confirmar conclusão da qualidade e revisar autorização após I/O em download privado, avançando apenas sobre falhas comprovadas.

Registro suplementar imutável ao relatório funcional anterior; commit documental [skip ci] para não reiniciar/interromper a homologação do SHA funcional.
