# V1.0 — reconciliação objetiva dos gates #266, #273 e #297

- Branch exclusiva: `integration/master-30-frentes`.
- Baseline Central (HEAD local = ref remota): `1b349107bd47477e698ccbe078275e96883073ea`; árvore Git `dc1a802f4d6f91d727c88f29b1b1e37829672935`; checkout novo, limpo.
- Ref remota de main na abertura: `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`. Um checkout antigo com alterações pendentes foi preservado sem alteração.
- Decisão: **NO_GO**. Nenhum teste aprovado repetido, nenhum merge, deploy, migração, expurgo, alteração de manifesto ou gateway IA.

## Evidência nova recuperada (não nova execução)

| Gate | SHA / execução verificável | Classificação |
|---|---|---|
| Qualidade do HEAD inicial | [52192616520 / 161395661422](https://github.com/jeffaxe81/dispatch/actions/runs/52192616520/job/161395661422), SHA exato `1b349107bd47477e698ccbe078275e96883073ea` | SUCCESS, 453 arquivos / 5133 testes, segurança, TypeScript, build e Docker; recuperação isolada também SUCCESS (job 161395661537); proposta R7 SKIPPED |
| Sequência, rollback, quotas e antirreplay | [52162661525 / 161298985694](https://github.com/jeffaxe81/dispatch/actions/runs/52162661525/job/161298985694), Central `7e5d985904183d1fdc3e296b6eeaf874308bd991`, Mobile PWA fixado `aef497e7bf2eb2db9301a8e0ae8c673163755c6b` | SUCCESS, R004 MySQL 8.4.13, 38/38. Logs contêm AXD_GPS_SEQUENCE_PERSISTENT_PASS, AXD_GPS_SEQUENCE_ROLLBACK_PASS, AXD_GPS_ACTOR_WRITE_QUOTA_PASS, AXD_GPS_ACTOR_REQUEST_QUOTA_PASS, AXD_GPS_CLUSTER_INGRESS_PASS e AXD_PWA_CANDIDATE_PAIR_PASS |
| Sessão/revogação MySQL | [52162099726](https://github.com/jeffaxe81/dispatch/actions/runs/52162099726) em `c8cad5debf877ed0a904d63e54cb673bbcc8f2ca` | SUCCESS; evidência técnica histórica, não aceite institucional |
| Quotas anteriores | [51292949318](https://github.com/jeffaxe81/dispatch/actions/runs/51292949318), [51295395105](https://github.com/jeffaxe81/dispatch/actions/runs/51295395105), [51301521291](https://github.com/jeffaxe81/dispatch/actions/runs/51301521291) | SUCCESS confirmados pela API. Não repetir; sucessor R004 também contém os marcadores |
| Offline/redistribuição | [relatório #326](2026-12-27_1803_UTC_ISSUE326_OFFLINE_RECONCILE_HOMOLOGATION.md), SHA `064449c4b435880dd877caecef826813816d8883` | 7/7 cenários web registrados no laboratório MySQL 8.0.46; não é MySQL 8.4, Android físico nem homologação atual do par |

A consulta de runs do HEAD inicial retornou Qualidade SUCCESS (push), sem runs de pull_request nesse SHA. A comparação `git diff --exit-code 7e5d985..HEAD -- server drizzle shared .github/workflows` retornou 0, sem diferenças nessas áreas. Os commits intermediários são documentação e tela/teste de ajuda do manual. A equivalência de código do backend e workflow sustenta preservar a evidência R004, **não** declarar novo R004 no HEAD. O R004 anterior de `c8cad5d` falhou, mas a regressão sucessora `7e5d985` passou; não repetir a falha histórica isoladamente.

## #266 — GPS: gates separados

- PASS técnico laboratorial: sequência, rollback, replay, quota de gravação/requisições/cluster e autorização por posse lógica individual; o serviço revalida atribuição ativa, escopo, sessão e equipe sob locks. Auditoria grava metadados de operação, sem coordenadas no evento GPS. Comprovação acima; não declarar posse física.
- BLOCKED por definição institucional: retenção/expurgo. `team_locations` contém coordenadas e timestamps; o serviço também mantém recibos de sequência e última posição. Não há política autorizada de prazos, exceções de preservação, descarte ou comportamento de backup/restore identificada para este gate. Alterar expurgo sem prazo autorizado pode apagar dados operacionais ou enfraquecer deduplicação/watermark. Nenhuma rotina destrutiva criada.
- PENDING decisão de contrato: ambos os routers mantêm captureId/sequence/deviceId opcionais; serviço preserva deduplicação por tupla para legado sem UUID e usa guarda de sequência quando aplicável. Obrigatoriedade global exige política explícita de compatibilidade e rollout; não quebrar clientes por suposição.
- BLOCKED externo: capacidade e limites sob carga real/WAF institucional, identificação/posse física nativa, Android em dispositivo físico, integração institucional e aceite independente do operador. A quota técnica não elimina estes requisitos.
- Estado: **OPEN — corrigida tecnicamente, aguardando gates residuais**, sem aceite integral.

## #273 — gateway IA futuro, fora da execução

Issue descreve contrato opcional futuro condicionado a configuração, consentimento, governança e entrega separada. Busca no HEAD inicial pelos identificadores do envelope/provedor proposto não encontrou implementação correspondente em server/shared/client. Resultado limitado a essa inspeção; nenhuma integração externa foi acionada. **OPEN — adiada por determinação explícita; não implementar endpoint/provider, não adicionar dependência, não alterar limites de GPS, não fechar.**

## #297 — coordenação 20 frentes

Reconciliar evidências sem duplicar execução:

- F01/F02/F03/F06/F11: R004 38/38 e sessão MySQL demonstram cenários técnicos (autorização, revogação, tenant, GPS e concorrência) no candidato identificado; não comprovam todos os requisitos de cada frente.
- F09/F10: par PWA fixado no R004 e evidência web #326 preservados; par atual, integração institucional e Android físico independentes ainda necessários.
- F08/F20: Qualidade no SHA inicial com build Docker e recuperação isolada; não equivale a validação final supply chain/release ou exercício operacional de restore.
- F04/F05/F07/F12–F19: não foi obtido aceite integral adicional específico nesta rodada; manter matriz anterior e identificar falhas concretas antes de alterar ou repetir homologação. Segurança na Qualidade não substitui prova individual dos scanners/gates; recuperação de imagem não equivale a restore de dados.
- Estado: **OPEN**. Não marcar checklist integral de nenhuma frente apenas por CI geral. Status global NO_GO até homologação institucional, física e operacional independente.

## Registro da execução

Comandos de inspeção: git ls-remote (TLS com CA do ambiente), clone exclusivo, git status, git rev-parse HEAD e HEAD^{tree}, git log/show/diff, git grep/rg dos contratos GPS; consulta API GitHub de refs, issues, workflows, jobs e logs sanitizados. Sem falha de runtime nova reproduzida; nenhum teste ou workflow disparado nesta triagem. Arquivos alterados somente registro de execução/STATUS/TRACEABILITY/HANDOFF/BACKLOG; qualquer CI do commit documental é distinta da evidência acima.

Próxima intervenção: obter política de retenção/compatibilidade e critérios de capacidade autorizados, então executar somente gate residual ainda não demonstrado; registrar resultados físicos/institucionais independentes. Não fazer merge/deploy, não encerrar issues sem aceite integral.
