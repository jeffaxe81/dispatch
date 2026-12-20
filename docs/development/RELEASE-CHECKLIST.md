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


## Atualização F20
- Qualidade Central 4850/4850 e R004 35/35 do par aprovado. APK/API34/API35 do Mobile atual aprovados com confirmação de MySQL 8.4, SHA Central e GPS; API36 em execução na coleta.
- Correção no relatório de readiness garante 0 gates reconhecidos se o manifesto for inválido; nova CI pendente. Nenhuma mudança nos gates reais.
- Central 0/3 e Mobile 0/4 gates externos evidenciados nos manifestos atuais; **NO-GO produtivo**. A contagem não é percentual global de implementação. [Relatório](runs/2026-12-20_162404_UTC_F20_RELEASE_GATE_INTEGRITY.md).
