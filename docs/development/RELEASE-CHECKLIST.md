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

## 2026-12-20 · F08 — RBAC no dashboard e mapa de equipes
[Relatório](runs/2026-12-20_F08_DASHBOARD_TEAM_READ_SCOPE.md). Central qualidade [50649941988](https://github.com/jeffaxe81/dispatch/actions/runs/50649941988) PASS, 4853/4853 testes, 436 suítes e build, recuperação e runner aprovados no SHA `455923f36c70f0d2ea3ab6e23592326e8b95d641`. Mobile Android [50649016978](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50649016978) APK e APIs 34/35/36 PASS, MySQL 8.4 real de laboratório, GPS e evidências do par conferidos; Mobile `9bc548c46fa0902734a3f7d08b170f8765581216`, Central runtime testado `e908a3bc66cdb3c6503d60670ed554c9350e499d`. R004 anterior 50648808570 PASS 35/35. Falha constatada por inspeção: dashboard e lista de equipes confiavam no papel legado e não aplicavam os limites dos grants dinâmicos da permissão consultada. Correção `73e9999e025669fd9bd06a0faa846800c20189ca`: escopo SQL antes dos agregados e leituras, unidade/equipe explícita, escopo vazio fail-closed e tenant corrente; regressão MySQL real adicionada para unidade, ausência de equipes, organização integral, movimentação de equipe e grant composto. Parse TypeScript local PASS; typecheck/build e execução R004 novos PENDING. Não houve reexecução manual de Android. A evidência anterior de Android permanece válida no par testado, não constitui aprovação do novo runtime Central. Gates externos Central 0/3, Mobile 0/4; produção NO-GO.


## 2026-12-20 · F08 — isolamento de ocorrências sem equipe e viaturas
[Relatório](runs/2026-12-20_174440_UTC_F08_INCIDENT_VEHICLE_READ_SCOPE.md). AXD-REQ-000004: commit funcional `0a98fbba4baa8c5d2ef90d111cc53fc5e447734a`, publicado e confirmado por releitura dos três arquivos. Escopo de unidade/equipe era ignorado por vehicles.list; incidents.get, evidence.list e timeline dispensavam o escopo integral quando a ocorrência não tinha equipe. Corrigidas as três leituras diretas e a consulta de viaturas (predicado SQL antes da leitura), preservando o acesso integral autorizado. Regressão real R004 ampliada com fixtures sintéticas de unidade/equipe/organização, unidade vazia, veículo sem equipe e transferência de equipe. Parse TypeScript dos três arquivos PASS; MySQL real não disponível localmente. CI do SHA funcional: [Qualidade 50658387931](https://github.com/jeffaxe81/dispatch/actions/runs/50658387931), [R004 50658387954](https://github.com/jeffaxe81/dispatch/actions/runs/50658387954), [Sessões 50658388034](https://github.com/jeffaxe81/dispatch/actions/runs/50658388034): em execução na coleta, PENDING até conclusão. Base `358c6a88912652dab6938b35f7d40174900cc133`: [qualidade 50651293219](https://github.com/jeffaxe81/dispatch/actions/runs/50651293219), [R004 50651293241](https://github.com/jeffaxe81/dispatch/actions/runs/50651293241), [sessões 50651293248](https://github.com/jeffaxe81/dispatch/actions/runs/50651293248) PASS. Android [50649016978](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50649016978) PASS no par anterior, sem repetição ou alteração Mobile. Próximo: confirmar os três workflows corretivos no SHA exato antes de novas mudanças de runtime; revisar escopos das outras rotas. Gates externos não alterados, produção NO-GO.


### F08 — evidências verificadas 2026-12-20_174617_UTC
[Adendo imutável](runs/2026-12-20_174617_UTC_F08_INCIDENT_VEHICLE_EVIDENCE.md): candidato funcional `0a98fbba4baa8c5d2ef90d111cc53fc5e447734a`: [R004 50658387954/job 156315447473](https://github.com/jeffaxe81/dispatch/actions/runs/50658387954/job/156315447473) PASS 36/36, MySQL 8.4.13 e marcadores AXD_FIELD_UI_CYCLE_PASS, AXD_CLOSURE_FORM_PASS, AXD_LOST_ACK_NO_REPLAY_PASS, AXD_PWA_CANDIDATE_PAIR_PASS (Mobile fonte 4bb59db32c5cd1746b4412184dd2f2d8e4ff1756). [Sessões 50658388034/job 156315448118](https://github.com/jeffaxe81/dispatch/actions/runs/50658388034/job/156315448118) PASS (sessões, revogação concorrente, rollback, falha/recuperação MySQL, RBAC e storage HTTP). [Qualidade 50658387931/job 156315447645](https://github.com/jeffaxe81/dispatch/actions/runs/50658387931/job/156315447645): em execução, passos concluídos: Set up job; Obter código; Preparar Node.js; Habilitar Corepack; Instalar dependências congeladas; Verificar integridade dos manifestos; Verificar segurança; Verificar TypeScript; Executar testes locais; Verificar pendências de homologação (somente leitura); Auditar evidências por fase — desenvolvimento somente; Testar proteção offline da homologação externa; Gerar build. Não repetir homologações aprovadas; aguardar qualidade se ainda pendente. Documentação sem alteração de runtime; produção NO-GO.


## 2026-12-20 · F08 — download privado de evidências e tenant proprietário
[Relatório](runs/2026-12-20_191014_UTC_F08_PRIVATE_EVIDENCE_TENANT.md). AXD-REQ-000004. Homologação anterior [Qualidade 50658387931/job 156315447645](https://github.com/jeffaxe81/dispatch/actions/runs/50658387931/job/156315447645) PASS 4.853/4.853, 436/436 suítes, TypeScript, segurança, build Docker e recuperação. Central funcional `010e2df2b720667454578675d23068406ac311da`: proxy de evidências não verificava tenant proprietário e dispensava escopo integral em ocorrências sem equipe. Correção: obter organização pelo vínculo incident_tenant_scopes; negar referência sem vínculo, empresa inativa/fora do escopo, cabeçalho contraditório, equipe transferida e grant restrito de leitura sem equipe. Links de download sem header continuam válidos quando titular autorizado, foto de perfil inalterada. Três testes unitários novos e smoke HTTP/MySQL ampliado com duas empresas, alteração de vínculo, escopo de equipe e escopo integral. Parse TypeScript 4/4 PASS local; Vitest e MySQL real PENDING na coleta. CI novo: [Qualidade 50667659773](https://github.com/jeffaxe81/dispatch/actions/runs/50667659773), [Sessões e Storage 50667659796](https://github.com/jeffaxe81/dispatch/actions/runs/50667659796), [R004 50667659798](https://github.com/jeffaxe81/dispatch/actions/runs/50667659798). Confirmar resultados antes de nova alteração funcional. Mobile preservado, Android anterior não repetido, gates externos NO-GO.
