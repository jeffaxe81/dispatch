# Pendências priorizadas
| ID | Prioridade | Trabalho | Estado |
|---|---|---|---|
| AXD-REQ-000001 | P0 | MySQL 8.4 real e precisão GPS | PENDING |
| AXD-REQ-000002 | P0 | Android API 34/35/36 | PENDING |
| AXD-REQ-000003 | P0 | Integração Central/Mobile e reconexão GPS | PENDING |
| AXD-REQ-000004 | P0 | Regressão sessões, RBAC, concorrência e idempotência | PENDING |
| AXD-REQ-000005 | P1 | Interface, segurança, PRs, builds e documentação | PENDING |
| AXD-REQ-000006 | P0 | Gate V1.0 | PENDING |
IDs iniciais deste registro; reconciliar com registros anteriores antes de expandir. PENDING significa ausência de evidência atual consolidada, não necessariamente ausência de implementação.

## 2026-12-19 · PWA integrada
[AXD-TEST-000005](runs/2026-12-19_190716_UTC_F05_PWA.md) PASS em Chrome com Mobile a8afc339c3c7, Central f4cafc2e4838 e MySQL 8.4.13. Verificado o ciclo desde o aceite até a conclusão, inclusive descarte de rascunho após alteração externa. Despacho preparado pelo backend. Android nativo permanece em laboratório. Produção NO-GO. Pendências de AXD-REQ-000003: formulário obrigatório, interrupção de rede durante comando e observação em campo.

## 2026-12-19 · Formulário obrigatório
[AXD-TEST-000006](runs/2026-12-19_1919_UTC_F06_FORM.md) · PASS [PWA e MySQL 8.4.13](https://github.com/jeffaxe81/dispatch/actions/runs/50528961641/job/155910890621), 21/21. HTTP 412 sem mudança de estado, revisão, evento ou auditoria de transição. Após regularização sintética e atualização, uma conclusão e uma nova auditoria.
Pendente verificar perda de resposta após a gravação, sem reenvio automático. Regularização simulada no banco. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2203-P10
[Relatório de execução](runs/2026-12-19_2203_UTC_PARALLEL10.md): concluída correção GPS de retenção com dez regressões Node locais (escopo AXD-REQ-000003). Teste de perda de resposta implementado no R004; execução integrada MySQL/Chrome e Vitest/build integral PENDING. Manter abertas homologação pós-commit, dispositivo físico, autenticação institucional e regressão concorrente; produção NO-GO.

## 2026-12-19 · AXD-20261219-2214-P10
[Relatório P10](runs/2026-12-19_2214_UTC_PARALLEL10_SECURITY.md): perda de ACK e concorrência status/jornada homologadas em MySQL 8.4.13; sessão concorrente corrigida e 3760 testes Mobile PASS. Correção preventiva de ADB em API 36 implementada, 8 testes sintéticos PASS, falta confirmar execução real após patch. R004 com pin Mobile novo, builds finais, aparelho físico, login institucional e restante de regressão/segurança PENDING; gate V1.0 NO-GO.

## 2026-12-19 · AXD-20261219-2227-ADB36 — homologação concluída
[Evidência final ADB API36](runs/2026-12-19_2227_UTC_ANDROID_ADBD_API36.md): recuperação de ADB/API36 e matriz de emulador 34/35/36 pós-correção encerradas (PASS), no par Mobile a8fa8066/Central f47c3a9. Manter abertas somente as demais lacunas de integração do candidato, aparelho físico, autenticação institucional, concorrência/segurança residual e gate V1.0. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2250-P10 — pendências V1.0
[Relatório P10](runs/2026-12-19_2250_UTC_P10_REMAINING_V1.md): correções de manifesto inválido, viatura/tenant/audit atômicos e epoch Mobile publicadas. Remover das pendências de implementação; ainda falta resultado real do R004 no par novo, qualidade Central, teste operacional físico e autenticação institucional, iOS conforme escopo da release, segurança/regressões comprovadas restantes. Não reabrir Android API 34/35/36 nem perda ACK já aprovada por padrão. Gate externo 0/4; produção NO-GO.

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
