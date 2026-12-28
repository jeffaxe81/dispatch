# #266 / #297 — revisão da posse GPS entre admissão e escrita

- Baseline local/remota: `fee41f0df1747362290dc295a0648e8ea0502487`, branch `integration/master-30-frentes`, checkout inicial limpo.
- Main inicial: `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`. **NO_GO**.

## Reconciliação formal do lote anterior

No SHA exato fee41f0, 3/3 workflows SUCCESS:
- [R004 52234066831 / job 161528233385](https://github.com/jeffaxe81/dispatch/actions/runs/52234066831/job/161528233385), 38/38 MySQL 8.4, log confirma AXD_GPS_REQUEST_QUOTA_ROLLBACK_PASS, AXD_GPS_ACTOR_REQUEST_QUOTA_PASS, AXD_GPS_ACTOR_WRITE_QUOTA_PASS, AXD_GPS_SEQUENCE_ROLLBACK_PASS, AXD_GPS_SEQUENCE_PERSISTENT_PASS, AXD_GPS_CLUSTER_INGRESS_PASS, e AXD_PWA_CANDIDATE_PAIR_PASS (Mobile PWA fixado aef497e7bf2eb2db9301a8e0ae8c673163755c6b).
- [Sessão 52234066874](https://github.com/jeffaxe81/dispatch/actions/runs/52234066874) SUCCESS.
- [Qualidade 52234066879 / job 161528234472](https://github.com/jeffaxe81/dispatch/actions/runs/52234066879/job/161528234472), 454 arquivos, 5141/5141 testes, build/Docker e recuperação de imagem SUCCESS.

## Falha nova comprovada — AXD-REQ-000003

A separação de transações em fee41f0 compara IDs de ocorrência/atribuição/organização, mas redistribuir A para B e de volta para A incrementa `incidents.statusRevision` sem substituir necessariamente a linha de atribuição. Uma captura admitida antes do ciclo ABA podia ser escrita após a volta com IDs iguais. RED focal: 1/1 FAIL, o serviço real resolveu em vez de rejeitar com CONFLICT; SQL simulado com mesma ocorrência, atribuição e organização, revisão 1 -> 3. Esse cenário não está coberto pelo caso anterior de troca do identificador de atribuição.

Correção: incluir a revisão monotônica na leitura bloqueada e comparar no fence antes/depois da admissão, mantendo o resto do contrato. O serviço falha fechado com CONFLICT se a revisão mudar (inclusive mudança legítima de situação no intervalo); o cliente deve obter nova captura após revalidação. Sem nova coluna, migration, alteração de coordenadas, limite de 250 m, quota, retenção ou API. A cobrança, já confirmada, permanece independente.

GREEN local: 21/21 (5 arquivos; 9/9 regressões de quota/revisão), `tsc --noEmit` PASS (runtime; tsconfig exclui testes), sintaxe Node dos testes R004 e quota + parse YAML PASS, git diff --check PASS. SQL simulado não é homologação MySQL.

Novos gates no R004 real: revogação após primeiro commit, redistribuição ABA modelada por dois UPDATEs comprometidos em conexão independente, quota mantida, nenhuma posição/recibo/auditoria publicada, cliente legado e sequenciado após nova admissão. Cenário de carga limitado: 32 solicitações concorrentes em dois processos (16 replays válidos, 16 conflitos), quota 32 e estado GPS intacto, métricas total/p50/p95/max sem limiar institucional inventado. Marcadores obrigatórios AXD_GPS_ADMISSION_REVISION_FENCE_PASS e AXD_GPS_BOUNDED_LOAD_PASS e marcador já confirmado AXD_GPS_REQUEST_QUOTA_ROLLBACK_PASS. CI do candidato novo PENDING; não declarar MySQL real ou desempenho PASS antes dos logs. Não executar novamente CI da baseline.

## #297 — classificação das 20 frentes

Estados referem-se ao critério integral de aceite da frente, não ao percentual de código implementado. Evidências do SHA fee41f0 são baseline; o candidato novo modifica apenas GPS/avaliação R004.

| Frente | Classificação | Evidência e gate residual |
|---|---|---|
| F01 Autenticação/revogação | Parcialmente aprovada | Sessão 52234066874 e R004 PASS; autenticação institucional/independente pendente. |
| F02 RBAC/delegação | Parcialmente aprovada | R004 38/38 e provas de delegação no caso; aceite independente pendente. |
| F03 Isolamento multi-tenant | Parcialmente aprovada | R004 em MySQL/PWA; cobertura institucional independente pendente. |
| F04 Gestão de ocorrências | Parcialmente aprovada | AXD_CLOSURE_FORM_PASS, AXD_FIELD_UI_CYCLE_PASS; aceite integral pendente. |
| F05 Motor de despacho | Parcialmente aprovada | AXD_INDIVIDUAL_OWNERSHIP_RACE/HANDOVER_PASS no R004; aceite operacional pendente. |
| F06 Concorrência/MySQL | Parcialmente aprovada | R004 38/38 e quotas/rollback PASS; revisão GPS/carga novas aguardam CI. |
| F07 Gitleaks/Semgrep/Checkov | Pendente | Verificação de segurança do Quality não equivale à prova individual dos scanners. |
| F08 Supply chain/containers | Parcialmente aprovada | Quality build/Docker/recuperação de imagem PASS; digest/SBOM e aceite de release pendentes. |
| F09 Central/Mobile | Bloqueada por dependência externa | R004 prova par PWA fixado, não par Mobile físico/institucional atual. |
| F10 Offline/reconexão | Parcialmente aprovada | AXD_LOST_ACK_NO_REPLAY_PASS e #326 (7/7 web MySQL 8.0.46 histórico); Android físico pendente. |
| F11 GPS/antirreplay | Parcialmente aprovada | Quotas e sequência PASS no baseline, nova revisão ABA PENDING; retenção/LGPD, legado, carga real e aparelho físico pendentes. |
| F12 GIS | Parcialmente aprovada | Histórico [F08 mapa de equipes](2026-12-20_F08_DASHBOARD_TEAM_READ_SCOPE.md); não equivale a GIS operacional/OSRM/aceite visual. |
| F13 Notificações | Pendente | Sem evidência específica de entrega, retry e falha reconciliada nesta coleta. |
| F14 SLA/workflows | Pendente | Sem resultado específico reconciliado ao candidato. |
| F15 Dashboard | Parcialmente aprovada | Histórico [F08 dashboard e escopo](2026-12-20_F08_DASHBOARD_TEAM_READ_SCOPE.md), testes de dashboard R004; aceite operacional pendente. |
| F16 UX/acessibilidade | Bloqueada por dependência externa | Evidência visual e Android histórica; validação física/acessibilidade independente pendente. |
| F17 REST/webhooks | Pendente | Sem aceite específico reconciliado de segurança, replay, entrega e observabilidade. |
| F18 Desempenho/carga | Pendente | Nova carga GPS limitada na CI, não é teste sistêmico nem SLA. |
| F19 Observabilidade/backup-restore | Bloqueada por dependência externa | [D-005](../../decisions/D005-backup-restore-proof.md): D-005A adaptadores determinísticos; D-005B requer ambiente isolado autorizado. Verificação de capacidade local: 11 variáveis exigidas ausentes (nomes apenas), mysql/mysqldump/Docker ausentes. Nenhum banco/storage acessado. |
| F20 CI/CD/release | Parcialmente aprovada | 3/3 workflows no baseline, candidato atual PENDING; NO_GO/release independente. |

Total: 12 parcialmente aprovadas, 5 pendentes, 3 bloqueadas por dependências externas; 0 com aceite integral. Não fechar #297. #273 OPEN, adiada, nenhum código IA. #266 OPEN, regressão ABA corrigida localmente com nova CI necessária. Sem merge/deploy/expurgo. NO_GO.

Próxima intervenção: conferir logs do candidato (marcadores, métricas e conclusão), corrigir somente nova falha comprovada. Tratar demais gates de laboratório específicos sem repetir aprovados; obter recursos de recuperação D-005B e política/aceite institucional quando necessário.
