# Matriz inicial de rastreabilidade
| Requisito | Evidência histórica | Implementação | Homologação |
|---|---|---|---|
| AXD-REQ-000001 | drizzle/0030_gps_millisecond_precision.sql; schema e journal inspecionados | Observada | PENDING |
| AXD-REQ-000002 | https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50501197238 | Não reavaliada | PENDING |
| AXD-REQ-000003 | https://github.com/jeffaxe81/axe-despacho-mobile/commit/214ea312fa0130f6fd8ccdd7db6a41c9689288e0 | Correção watcher publicada | PENDING integração |
| Qualidade Mobile | https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50501197212 | Não aplicável | PASS histórico |
| AXD-REQ-000004 | Proteções transacionais observadas em server/dbLegacy.ts | Parcialmente inspecionada | PENDING |
| AXD-REQ-000005 | Sem evidência consolidada atual | Não reavaliada | PENDING |
| AXD-REQ-000006 | Gate final | Não reavaliada | PENDING |
Não confundir inspeção estática com execução. Reconciliar IDs e evidências com registros existentes. Nenhum teste novo executado neste lote.

## 2026-12-19 · atendimento em campo
[F05/F09 · ciclo de ocorrências](runs/2026-12-19_183722_UTC_F05_OCORRENCIAS.md). PASS no escopo testado: Mobile 086a2c69a7e0 (3739 testes), Central 54f22c67b340 + f2d27ff13fb7 (4840 testes e 21 no MySQL 8.4.13). Android 50524645069 PASS (APIs 34/35/36) com a Central anterior. PENDING: fluxo integrado na interface real com a nova Central e liberação institucional. Produção NO-GO.

| ID | Requisito | Falha e correção | Evidência | Estado |
|---|---|---|---|---|
| AXD-TEST-000003 | AXD-REQ-000003 | AXD-BUG-000003 / AXD-FIX-000003 por repositório | 50524645143, 50524893994 | PASS unitário |
| AXD-TEST-000004 | AXD-REQ-000004 | Concorrência de conclusão e preservação do início | 50524893986 | PASS HTTP/MySQL |

## 2026-12-19 · PWA integrada
[AXD-TEST-000005](runs/2026-12-19_190716_UTC_F05_PWA.md) PASS em Chrome com Mobile a8afc339c3c7, Central f4cafc2e4838 e MySQL 8.4.13. Verificado o ciclo desde o aceite até a conclusão, inclusive descarte de rascunho após alteração externa. Despacho preparado pelo backend. Android nativo permanece em laboratório. Produção NO-GO.

| ID | Requisito | Evidência | Resultado |
|---|---|---|---|
| AXD-TEST-000005 | AXD-REQ-000003 | [R004](https://github.com/jeffaxe81/dispatch/actions/runs/50527711249/job/155906984284) | PASS PWA/HTTP/MySQL |

## 2026-12-19 · Formulário obrigatório
[AXD-TEST-000006](runs/2026-12-19_1919_UTC_F06_FORM.md) · PASS [PWA e MySQL 8.4.13](https://github.com/jeffaxe81/dispatch/actions/runs/50528961641/job/155910890621), 21/21. HTTP 412 sem mudança de estado, revisão, evento ou auditoria de transição. Após regularização sintética e atualização, uma conclusão e uma nova auditoria.
AXD-REQ-000003 · Central 86fa3694e3105139ebc699f1bcb52e0479d0a1d2 · Mobile a8870b77a8fbe94ea79a89fa26682e9b84ead0ef

AXD-TEST-000007 · Mobile 6c3906a8b7735363ee5b1057cf05413a03ca9c81 · [GPS Android 34/35/36](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50529760293) PASS em emuladores com Central f47c3a9780d1. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2203-P10
| Requisito | Intervenção | Commit | Evidência / resultado |
|---|---|---|---|
| AXD-REQ-000003 | Histórico GPS: expiração e limite também na rejeição | Mobile `65c33393cab56d12db325b62d479f001b3163820` / `c92e486b351c03c7a134796ea264004355194e03` | [Relatório de execução](runs/2026-12-19_2203_UTC_PARALLEL10.md); 10 PASS Node local |
| AXD-REQ-000003 / 000004 | Perda do ACK de pausa após gravação, sem reenvio | Central `1d0eb45c7961d34fcb2e589bdef892aecd48b34b` | Sintaxe PASS; R004 real PENDING |

## 2026-12-19 · AXD-20261219-2214-P10
| Requisito | Intervenção | Commit / evidência | Estado |
|---|---|---|---|
| AXD-REQ-000003 | Perda de ACK sem replay | [50545452898](https://github.com/jeffaxe81/dispatch/actions/runs/50545452898) e [50546857369](https://github.com/jeffaxe81/dispatch/actions/runs/50546857369) | PASS Chrome/MySQL 8.4.13 |
| AXD-REQ-000004 | Negativa de sessão durante cancelamento | `f69858cbebee94578be93263a54dbbbd92095dc1`, [50546778583](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50546778583) | PASS 10/10 local + 3760/3760 Vitest |
| AXD-REQ-000004 | Status/jornada concorrente | `b966fb723c960045da321f416edfe28ed9e5027b`, `3c7ceb7f77a4e20ebd351d26b91a09ef883f6a23` · [50546857369](https://github.com/jeffaxe81/dispatch/actions/runs/50546857369) | PASS 22/22 MySQL real |
| AXD-REQ-000002 | Reinício adbd, UID real exigido | `4bc827337d94812bbcba6e1002b84b3df0e2e264`, `56f1f57a42a3a46b26c73fa0bbb9f6c675fc06fa` | PASS 8/8 simulados; emulador PENDING |
| AXD-REQ-000005 | Gate exige marcadores de evidência | [Relatório P10](runs/2026-12-19_2214_UTC_PARALLEL10_SECURITY.md), `ef91d85e43b3c0a91437c99a55bd555564bd93a6` | PASS 10/10 local e [50546732663](https://github.com/jeffaxe81/dispatch/actions/runs/50546732663) |

## 2026-12-19 · AXD-20261219-2227-ADB36 — homologação concluída
| Requisito | Correção verificada | Evidência | Estado |
|---|---|---|---|
| AXD-REQ-000002/000003 | UID ADB exato/estável; recuperação socket closed | [Evidência final ADB API36](runs/2026-12-19_2227_UTC_ANDROID_ADBD_API36.md), [50547843476](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476), [API36 job](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476/job/155970744601); Mobile `a8fa8066da42034704128e39e1a83af3175bbe17` / Central `f47c3a9780d1858d9b712bd9e6d769548e494233` | PASS APK e emuladores 34/35/36, MySQL 8.4.13, GPS e gate |

## 2026-12-19 · AXD-20261219-2250-P10 — pendências V1.0
| Requisito | Falha/correção | Commit e evidência | Estado |
|---|---|---|---|
| AXD-REQ-000005 | Manifesto inválido com apresentação indevida e owner placeholder | Mobile `0796cf666a2768e07278f8f170679496c20df503`, `1369dabc4e9132016fda3a5dc2a98acb5450d630`; [50549786772](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50549786772); [Relatório P10](runs/2026-12-19_2250_UTC_P10_REMAINING_V1.md) | PASS 10/10 paralelos e CI 15/15; gate externo 0/4 |
| AXD-REQ-000004 | Viatura órfã/auditoria indevida após falha de vínculo; concorrência tenant/equipe | Central `8467bfcec5f4e0f39cb6edbf544691e7b2892d48`, `898c515ac07bb00966f1859f1ed482c55b919c9f`, `4f81613570e88d708c26f40426f7e1bb5dbb7040` | PASS 10/10 locais; MySQL real [50549997354](https://github.com/jeffaxe81/dispatch/actions/runs/50549997354) PENDING |
| AXD-REQ-000004 | Ação/retenção de resumo com snapshot expirado, epoch antigo, rede/visibilidade | Mobile `ec390c3ebc5c9428f0070604c5100300f0c87e2f`, `6dd183905c88df73b8d34e1ab201a013ee2fadb1`, `116c6d69fbb34f11be44777c773a64eb07ccb64c`; [50549999791](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50549999791) | PASS 12/12, 6/6 local, 3772 Vitest CI |
| AXD-REQ-000003/000004 | Integração do candidato funcional recém-publicado | Central pin `664cd79307ef67d1a335d20e6038ed65f0c94d57`; [50550078033](https://github.com/jeffaxe81/dispatch/actions/runs/50550078033) | MySQL/Chrome PENDING |

## AXD-20261219-2250-P10 — adendo verificado 22:52 UTC
[Relatório atualizado](runs/2026-12-19_2250_UTC_P10_REMAINING_V1.md). [R004 50550078033/job 155976993394](https://github.com/jeffaxe81/dispatch/actions/runs/50550078033/job/155976993394) **PASS 23/23 em MySQL 8.4.13 real**; criação atômica, rollback/retry e transferência concorrente de equipe PASS; Chrome/PWA no pin exato `116c6d69fbb34f11be44777c773a64eb07ccb64c` e Central `664cd79307ef67d1a335d20e6038ed65f0c94d57`. Marcadores de integração e checkout confirmados. R004 desse candidato encerrado; não repetir. Qualidade Central cancelada nos SHAs anteriores; consultar execução do HEAD documental. Manter apenas lacunas de qualidade final, físico/institucional e gates externos. Produção NO-GO.


## 2026-12-20 · F08/F09 — revalidação transacional de status e jornada
[Relatório F08/F09](runs/2026-12-20_110748_UTC_F08_TEAM_WRITE.md) · Central `b325f2cfd80d4dda63a6a7b3be3fa555e27f5845` / Mobile `826f679c70c83905ce4672fbc614c00f679591a1`. Provada ausência de revalidação no write boundary; corrigidos sessão, ator atual, teams.manage, tenant e escopo sob locks na mesma transação de alteração/auditoria. [R004 50617047992/job 156186070840](https://github.com/jeffaxe81/dispatch/actions/runs/50617047992/job/156186070840) PASS 24/24 em MySQL 8.4.13, novo teste de transferência/revogação/perda de grant e teste concorrente PASS; logs confirmam pin Mobile e AXD_FIELD_UI_CYCLE_PASS, AXD_CLOSURE_FORM_PASS, AXD_LOST_ACK_NO_REPLAY_PASS. [Sessões 50617048015](https://github.com/jeffaxe81/dispatch/actions/runs/50617048015) PASS. [Qualidade 50617048029](https://github.com/jeffaxe81/dispatch/actions/runs/50617048029) PENDING na coleta (diagnóstico e imagem de recuperação PASS). Android [50614225726](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50614225726) 4/4 PASS no candidato Mobile acima com Central anterior f47c3a9780d1858d9b712bd9e6d769548e494233; não repetir emuladores sem alteração relevante. Próximo: verificar qualidade do SHA corretivo, dispositivo físico, login institucional e gates operacionais externos. Produção NO-GO.


## 2026-12-20 · F08 — cadastro de equipes protegido no limite de escrita
[Relatório](runs/2026-12-20_114209_UTC_F08_TEAM_CREATE.md) · Central `26aa005e89f3626bf04e208fac9591260ce35e01`. Qualidade anterior [50617048029](https://github.com/jeffaxe81/dispatch/actions/runs/50617048029) PASS 4.840/4.840 (434/434 suítes). Corrigida ausência de revalidação transacional de sessão/ator/teams.manage no cadastro, vínculo organização/unidade, grant restrito a equipe e expiração; ambos os roteadores fornecem identidade. [R004 50620174921](https://github.com/jeffaxe81/dispatch/actions/runs/50620174921) PASS 25/25 em MySQL 8.4.13; teste novo confirma negações sem inserção/auditoria. Sessões [50620174908](https://github.com/jeffaxe81/dispatch/actions/runs/50620174908) e jornada [50620174950](https://github.com/jeffaxe81/dispatch/actions/runs/50620174950) PASS (jornada 7/7). Qualidade do novo SHA [50620174962](https://github.com/jeffaxe81/dispatch/actions/runs/50620174962): TypeScript, segurança, testes locais, build, diagnóstico runner e imagem de recuperação PASS; empacotamento Docker PENDING na coleta. Próximo: consultar conclusão da qualidade e investigar somente outras falhas comprovadas. Android não reexecutado; login externo permanece em laboratório. Produção NO-GO.


## 2026-12-20 · F08/F09 — cadastro de veículos, perfis e permissões
[Relatório](runs/2026-12-20_115218_UTC_F08_VEHICLE_ROLE_CATALOG.md) · Central `742ca09f249d927bc6052fbb57d73e0f4f9bfdf5`. Qualidade anterior [50620174962](https://github.com/jeffaxe81/dispatch/actions/runs/50620174962) PASS 4.840/4.840 (434/434 suítes, Docker PASS). Corrigida revalidação transacional de sessão, ator, vehicles.manage e escopo de equipe/tenant/unidade; veículo legado vinculado à organização da equipe bloqueada. Catálogo global createAccessRole/createAccessPermission agora exige sessão, roles.create e Super Administrador avante da gravação sob locks. [R004 50621225794](https://github.com/jeffaxe81/dispatch/actions/runs/50621225794) PASS 27/27 MySQL 8.4.13, regressões novas e ciclo Central/Mobile PASS. [Sessões 50621225862](https://github.com/jeffaxe81/dispatch/actions/runs/50621225862) PASS. [Qualidade 50621225829](https://github.com/jeffaxe81/dispatch/actions/runs/50621225829): TypeScript, segurança, testes locais, build, diagnóstico runner e imagem de recuperação PASS; empacotamento Docker PENDING na coleta. Próximo: consultar qualidade e revisar administração de usuários RBAC. Android não reexecutado. Login institucional permanece em laboratório. Produção NO-GO.


## 2026-12-20 · F08/F09 — administração de usuários e delegação
[Relatório](runs/2026-12-20_120456_UTC_F08_ADMIN_RBAC.md) · Central `482e71be10fd266a2e777b24c79d9baf277cbd16`. Qualidade anterior [50621225829](https://github.com/jeffaxe81/dispatch/actions/runs/50621225829) PASS 4.840/4.840, 434/434 suítes e Docker. Corrigidas seis operações HTTP administrativas: criação/alteração de conta, perfil/credenciais, atribuição/ativação de papel legado; guard de Super Administrador global com sessão, ator/alvo e grants sob locks; delegação organizacional preservada no laboratório, validade reavaliada após locks. [R004 50622381365](https://github.com/jeffaxe81/dispatch/actions/runs/50622381365) PASS 28/28 MySQL 8.4.13; negações sem mutação/auditoria e ciclo Central/Mobile PASS. [Sessões 50622381288](https://github.com/jeffaxe81/dispatch/actions/runs/50622381288) PASS, [jornada 50622381262](https://github.com/jeffaxe81/dispatch/actions/runs/50622381262) PASS 7/7. [Qualidade 50622381264](https://github.com/jeffaxe81/dispatch/actions/runs/50622381264): TypeScript, segurança, diagnóstico runner e imagem de recuperação PASS; testes locais PASS; build PASS; Docker PENDING. Próximo: qualidade e escritores administrativos restantes. Android não reexecutado. Login institucional permanece em laboratório. Produção NO-GO.


## 2026-12-20 · F08/F09 — organizações, unidades e configuração global
[Relatório](runs/2026-12-20_121741_UTC_F08_ORG_GLOBAL_SETTINGS.md) · Central `5913ad615272f0f9f16f04853725ae7819f49cef` (funcional) + `03e42b5a4f0c326dba1911e5454967e3716d3ce4` (regressão). Qualidade anterior [50622381264](https://github.com/jeffaxe81/dispatch/actions/runs/50622381264) PASS 4.840/4.840 (434/434 suítes e Docker). Corrigidos guard transacional session/actor/system.configure, isolamento e locks de organizações/unidades, códigos por organização e prevenção de vínculos inválidos/ciclos; bootstrap rejeita reinicialização; settings de mapa, reset e instalação QA revalidam Super Administrador. R004 [50623475794](https://github.com/jeffaxe81/dispatch/actions/runs/50623475794) PASS 30/30 MySQL 8.4.13 (hierarquia concorrente, negações sem mutação, integração Central/Mobile); sessões [50623475770](https://github.com/jeffaxe81/dispatch/actions/runs/50623475770) PASS. Qualidade [50623475785](https://github.com/jeffaxe81/dispatch/actions/runs/50623475785) FAIL 1 em solutionReset.test.ts (4.840/4.841), mismatch do campo kind de sessão; assert corrigido para validar sessão e snapshot completos em `03e42b5a4f0c326dba1911e5454967e3716d3ce4`. Qualidade corretiva [50623955648](https://github.com/jeffaxe81/dispatch/actions/runs/50623955648): em execução na coleta, sem repetir manualmente homologações aprovadas. Próximo: confirmar qualidade corretiva; investigar limite de escrita de foto/perfil e demais operações administrativas. Android não reexecutado, login institucional em laboratório, produção NO-GO.


## 2026-12-20 · F08/F09 — foto de perfil e integração simulada
[Relatório](runs/2026-12-20_123431_UTC_F08_PROFILE_INTEGRATION_ADMIN.md) · Central `13e0113cb7816cd282650706136995d46cc3d2a5`. Qualidade corretiva anterior [50623955648](https://github.com/jeffaxe81/dispatch/actions/runs/50623955648) PASS 4.841/4.841, 434/434 suítes, Docker PASS. Corrigidas 12 rotas HTTP: upload administrativo revalida sessão/ator/Super Administrador/users.edit/usuário-alvo sob locks antes do storage e novamente após I/O com timeout de 15 s; 11 operações de catálogo global de integrações, webhooks, credenciais e OpenAPI exigem grant global corrente, incluindo dupla permissão para gerar conector; locks do alvo impedem leituras obsoletas e serializam geração concorrente. R004 [50625354488](https://github.com/jeffaxe81/dispatch/actions/runs/50625354488) PASS 31/31 MySQL 8.4.13: negativas sem mutação/auditoria, duas conexões independentes retornam o mesmo conector, integração Central/Mobile PASS. Sessões [50625354521](https://github.com/jeffaxe81/dispatch/actions/runs/50625354521) PASS. Qualidade [50625354515](https://github.com/jeffaxe81/dispatch/actions/runs/50625354515): segurança, TypeScript, testes locais, build, runner e imagem de recuperação PASS; Docker in_progress. Upload positivo testado com storage simulado; R004 prova negativas antes de I/O real. Risco residual: upload aceito pelo provedor seguido de falha SQL pode deixar objeto privado órfão sem referência; não foi implantada reconciliação de fotos. Próximo: verificar qualidade, autorização transacional da pré-aprovação ALRT e escopo dos leitores globais, escritores de workflows e revisão de evento externo; não executar aprovação real. Android não repetido; login institucional em laboratório; produção NO-GO.

### Adendo de homologação · 2026-12-20T12:35:02.027Z
[Qualidade 50625354515](https://github.com/jeffaxe81/dispatch/actions/runs/50625354515), job [156211974449](https://github.com/jeffaxe81/dispatch/actions/runs/50625354515/job/156211974449): **PASS integral** no commit funcional `13e0113cb7816cd282650706136995d46cc3d2a5`, 4.843/4.843 testes locais, 434/434 suítes (profilePhoto.test.ts: 4/4), segurança, TypeScript, recuperação, build e Docker PASS. R004 31/31 e sessões PASS previamente comprovadas. Nenhum workflow reexecutado manualmente. Próximo: pré-aprovação ALRT, leitores de catálogo, demais escritores administrativos; produção NO-GO.


## 2026-12-20 · F08/F09 — correção ALRT e CI
| Requisito | Correção | Evidência | Estado |
|---|---|---|---|
| AXD-REQ-000004 | Encaminhamento de autorização e tenant para transação; eliminação do override inseguro | `6b7c9bea6ffebb6dbb53d6b16e193ada5ea6f598`, `b2197c28b418572662d2f0ddee8c271e5633953a`; [R004 50633478933](https://github.com/jeffaxe81/dispatch/actions/runs/50633478933) 33/33 e [Qualidade 50633932031](https://github.com/jeffaxe81/dispatch/actions/runs/50633932031) | PASS TypeScript/R004; regressão pós-fix PENDING |
| AXD-REQ-000005 | 126 procedimentos inventariados; testes negativos e locks no harness | `5e203d4be8763f818a5e1c7601787d5e950581f4`; [Relatório](runs/2026-12-20_1356_UTC_F08_ALRT_COMPILE_RECOVERY.md) | PENDING CI final |
| AXD-REQ-000002 | Maven 429; retry APK aprovado. Reinício force_stop API34 não confirmado | [50631640979](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50631640979) | APK/API35 PASS; API34 FAIL, API36 PENDING |


## 2026-12-20 · ALRT — afinidade de sessão MySQL
[Relatório](runs/2026-12-20_ALRT_RATE_POOL_AFFINITY.md) · AXD-REQ-000004: corrigida a aquisição/liberação de GET_LOCK em consultas independentes do pool; reserva e liberação usam a mesma conexão física, com descarte em caso de liberação incerta. Regressão R004 com oito chamadas e dois pools; MySQL 8.4 e qualidade do candidato PENDING. Qualidade do candidato anterior [50634288742](https://github.com/jeffaxe81/dispatch/actions/runs/50634288742) PASS 4848/4848. Android [50631640979](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50631640979): APK/API35/API36 PASS; reexecução API34 [156263756549](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50631640979/job/156263756549) FAIL GPS_RELAUNCH_UNSTABLE. Próximos: homologar R004 e qualidade do novo candidato, verificar causa do processo instável na API34, manter gates externos. Produção NO-GO.


## 2026-12-20 · F08/F05 — isolamento das consultas de equipes e viaturas
[Relatório](runs/2026-12-20_155417_UTC_F08_TEAM_VEHICLE_READ_SCOPE.md). Central base `8263f79633582c6bc5de3f337fe5950fa31bfa13`: [qualidade 50642511224](https://github.com/jeffaxe81/dispatch/actions/runs/50642511224) PASS 4848/4848, [R004 50642511439](https://github.com/jeffaxe81/dispatch/actions/runs/50642511439) PASS 34/34 MySQL 8.4.13, [sessões 50642511270](https://github.com/jeffaxe81/dispatch/actions/runs/50642511270) PASS. Correção `049c5e4fc5710e2101142d64ebc3a2a976fc34d4`: junções tenant-aware não projetam viatura externa/sem escopo ou metadados/ID de equipe estrangeira em registros históricos inconsistentes; mantém os registros próprios e os dados persistidos. Novo teste R004, sintaxe Node PASS; homologação do novo candidato PENDING. Mobile [50646203592](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50646203592) PASS; [50646203583](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50646203583) APK PASS, API34/35 em execução e API36 na fila na última consulta. Próximo: resultados R004/qualidade e Android, investigar falhas comprovadas antes de avançar para gate. Produção NO-GO.


## 2026-12-20 · F05/F20 — par de candidatos para integração
[Relatório](runs/2026-12-20_161339_UTC_F05_PWA_CANDIDATE_PAIR.md). Central `55ac98aeafbe5f608213cbd8d4584633938ffeb9`: [qualidade 50646730626](https://github.com/jeffaxe81/dispatch/actions/runs/50646730626) PASS 4848/4848, [R004 50646730622](https://github.com/jeffaxe81/dispatch/actions/runs/50646730622) PASS 35/35. Mobile `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756`: [Android 50646203583](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50646203583) PASS APK e API34/35/36; logs force_stop e permission_loss PASS, Central Android anterior `f47c3a9780d1858d9b712bd9e6d769548e494233`; R004 PWA anterior `826f679c70c83905ce4672fbc614c00f679591a1`. Corrigida a defasagem do pin PWA com `a17ae08fe1a1ca4843fecd0732f02195db898715`: pin Mobile único, validação dos SHAs antes/depois e marcador do par somente após três provas reais. YAML, shell e estrutura local PASS; nova execução PENDING. Próximo: Mobile testar contra o SHA Central deste lote; congelar par de fontes e conferir evidências cruzadas, sem alterar autorização produtiva. Produção NO-GO.


## 2026-12-20 · F20 — integridade do relatório de liberação operacional
[Relatório](runs/2026-12-20_162404_UTC_F20_RELEASE_GATE_INTEGRITY.md). Central `e908a3bc66cdb3c6503d60670ed554c9350e499d`: [qualidade 50648808595](https://github.com/jeffaxe81/dispatch/actions/runs/50648808595) PASS 4850/4850, 436 suítes; [R004 50648808570](https://github.com/jeffaxe81/dispatch/actions/runs/50648808570) PASS 35/35 e marcador do par Central atual/Mobile fonte `4bb59db32c5cd1746b4412184dd2f2d8e4ff1756`. Mobile `9bc548c46fa0902734a3f7d08b170f8765581216`: [qualidade 50649016970](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50649016970) PASS; [Android 50649016978](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50649016978) APK/API34/API35 PASS contra `e908a3bc66cdb3c6503d60670ed554c9350e499d`, MySQL 8.4 e identidade verificadas; API36 em execução na coleta. Falha reproduzida: manifesto inválido exibia 0% (3/3 gates) e todos como evidenciados. Correção `459c6071585c8a79e0eb823567e5ac2e8ad2a7ae`: invalidade estrutural zera contagem, restaura todos os IDs pendentes e relatório marca não validado; conjunto de SHAs/versões incompatível fica explicitamente bloqueado. Sete testes Node com código real PASS, três regressões Vitest acrescentadas, CI novo PENDING. Manifestos externos permanecem 0/3 Central e 0/4 Mobile; sem runtime operacional alterado. Produção NO-GO.
