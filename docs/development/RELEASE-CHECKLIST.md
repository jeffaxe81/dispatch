# Gate V1.0
- [ ] MySQL 8.4 real homologado
- [ ] Android API 34/35/36 homologados
- [ ] GPS e integração ponta a ponta aprovados
- [ ] Sessões, RBAC, isolamento e concorrência aprovados
- [ ] Regressão e segurança aprovadas
- [ ] Zero falhas críticas ou bloqueantes conhecidas
- [ ] Builds reproduzíveis e instalação validada
- [ ] Backup/restore e rollback validados
- [ ] Documentação e evidências versionadas
- [ ] SHAs e artefatos confirmados
Checklist inicial não representa reprovação; exige evidência atual. Gate técnico não autoriza deploy produtivo.


## Evidência de laboratório em 2026-12-20
- Central: qualidade 4848/4848 e R004 35/35 no candidato `55ac98aeafbe5f608213cbd8d4584633938ffeb9` (links no [relatório](runs/2026-12-20_161339_UTC_F05_PWA_CANDIDATE_PAIR.md)).
- Mobile: APK/API34/35/36 aprovados no candidato `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756`, com Central anterior; não equivale ao par novo.
- Novo pin PWA/Android: PENDING até CI e inspeção dos SHAs da evidência do par congelado.
- Gates externos (autenticação institucional, GPS/ambiente real, instalação e rollback reais): PENDING. Produção NO-GO; os resultados de laboratório não substituem os requisitos reais.
