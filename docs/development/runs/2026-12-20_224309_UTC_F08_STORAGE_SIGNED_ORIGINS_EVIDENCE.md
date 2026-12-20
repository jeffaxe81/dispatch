# F08/F11 — homologação e evidências de URLs assinadas



### 2026-12-20_224309_UTC — homologação do endurecimento de URLs assinadas
- [Evidência](runs/2026-12-20_224309_UTC_F08_STORAGE_SIGNED_ORIGINS_EVIDENCE.md). SHA funcional `bbe00e6a80418f6e99206fea46dd86f788209ca5`.
- [Sessões/Storage 50689823709/job 156414246468](https://github.com/jeffaxe81/dispatch/actions/runs/50689823709/job/156414246468): PASS integral em MySQL 8.4.13; logs confirmam sessão/replay, recuperação, presign/PUT/GET por HTTP loopback, evidência com hash, negativas e reconciliação, foto GET/HEAD privada e autorização pós-I/O. Provedor externo real não testado.
- [Qualidade 50689823710/job 156414246577](https://github.com/jeffaxe81/dispatch/actions/runs/50689823710/job/156414246577): PENDING somente empacotamento Docker. Segurança, TypeScript, testes locais e build PASS; recuperação e diagnóstico do runner PASS. Não inferir aprovação de Docker enquanto não concluído.
- Próximo: confirmar qualidade integral e somente então revisar integridade criptográfica de fotos de perfil e demais pendências comprovadas; NO-GO externo. Sem repetição de CI aprovado, sem alterações Mobile/main/produção.

O smoke HTTP com MySQL testa armazenamento simulado em loopback, e não o provedor institucional. A reprodução HTTP local do redirecionamento e destino não aprovado está no relatório [anterior](2026-12-20_223956_UTC_F08_STORAGE_SIGNED_ORIGINS.md). Não há aprovação de produção.
