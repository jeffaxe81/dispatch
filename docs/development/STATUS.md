
## 2026-12-28 UTC — Lote 1 F284 D8–D11 aprovadas (laboratório)
[Registro](runs/2026-12-28_LOTE1_F284_LAB_ACCEPTANCE_AND_RECEIPT.md) · F281 inventário agregado NULL/0, CI 52403289787 SUCCESS; #297 quatro CIs dos workflows SUCCESS, scanners FAIL. F284 candidato 0040 + descritor/rollback/replay e backend estritamente de laboratório, 13/13 sintéticos locais; R004 e qualidade PENDING. Sem endpoint, fila cliente ou expurgo; #266/#297 abertas, #273 adiada, GLOBAL NO_GO.

## 2026-12-28 UTC — #259: reconciliação dos P0
[Relatório](runs/2026-12-28_P0_RECONCILIATION_259.md) · `9144e3d5`. 14 P0 avaliados um a um: 13 já atendidos, R081 ganhou `server/dbUnavailableWriteGate.test.ts`; R022/R092 dependem de homologação externa. Inventário 25 integrados / 75 pendentes. GLOBAL NO_GO.

## 2026-12-29 — Lote 1 F284 replay HTTP
[Registro](runs/2026-12-29_LOTE1_F284_HTTP_REPLAY_QUEUE.md): CI anterior qualidade PASS, scanners FAIL; correção pontual da ordem recibo/CAS nas duas rotas e limpeza local no logout. Ensaio R004 usa fila real e replay HTTP; CI nova PENDING. Não equivale a UI/Mobile integrados. GLOBAL NO_GO.

## 2026-12-29 — Lote 1 F284 ajuste do ensaio R004
[Registro](runs/2026-12-29_LOTE1_F284_R004_SESSION_FIXTURE.md): R004 anterior 42/43, 409 correto entre sessões; corrigida identidade do fixture e acrescentado teste negativo. Novo R004 PENDING. Qualidade, cursor PWA e auth anteriores PASS; scanners FAIL. GLOBAL NO_GO.

## 2026-12-29 — F284 epoch de sessão autenticado
[Registro](runs/2026-12-29_LOTE1_F284_AUTHENTICATED_EPOCH.md): R004 anterior 43/43 e qualidade PASS; marcador de igualdade laboratorial obrigatório no endpoint experimental, revalidação antes da escrita. 3/3 testes puros PASS, novo R004 PENDING. Persistência/UI/Android pendentes. GLOBAL NO_GO.

## 2026-12-29 — F284 par Mobile atual / MySQL real
[Registro](runs/2026-12-29_LOTE1_F284_MOBILE_MYSQL_UI.md): cenário adicional R004 com PWA opt-in real, perda de ACK e replay, fixado em Mobile 3c2f2ba. Sintaxe e diff check PASS; execução do novo SHA PENDING. Preservados ensaios anteriores e GLOBAL NO_GO.

## 2026-12-29 — F284 aceite técnico laboratorial registrado
R004 52554738762 PASS 44/44, par Central 27e4c25 / Mobile 3c2f2ba; qualidade Central 52554738725 PASS, Mobile 2a626a5 qualidade 52555451298 PASS 3885 testes e regressão Chromium F284. [Evidência e residual](runs/2026-12-29_LOTE1_F284_MOBILE_MYSQL_UI.md). Ajuste mínimo de compatibilidade no teste tem CI própria pendente; não equivale a aceite institucional/físico/operacional. GLOBAL NO_GO.

## 2026-12-29 UTC — Lote 1: evidência F284 confirmada e par Android atualizado
[Registro](runs/2026-12-29_185958_UTC_LOTE1_ANDROID_CURRENT_PAIR.md): R004 52556054798 PASS 44/44; Central qualidade 52556054867 PASS 5231/5231; Mobile qualidade 52555451298 PASS 3885/3885; Android 52555451307 4/4 PASS com Central histórica c7920f5, não candidato atual. Scanners 52556054776 FAIL (12/3/1566, 11 segurança; delta no-replaceall removido). Fixture Android adaptado ao requisito de posse individual GPS; checagem estrutural/sintaxe PASS; novo par Android PENDING. Rotação externa D4 não verificada nesta rodada; #266/#297 abertas, #273 adiada. GLOBAL NO_GO.

## 2026-12-29 UTC — Lote 1: liberação técnica de laboratório
[Deliberação](runs/2026-12-29_204355_UTC_LOTE1_LIBERACAO_TECNICA_LAB.md): Central 1ed595f qualidade 5231/5231 e auth MySQL PASS; Mobile b54be0e qualidade 3885/3885, Android [52594047774](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774) tentativa 2 SUCCESS (APK + API34/35/36). Reteste exclusivo API34 162794321583 confirmou GPS permission_loss/force_stop e isolamento F284; primeira falha intermitente preservada, causa não comprovada. F284 R004 44/44 no par registrado, PWA lab apenas. GO laboratório no candidato testado; #266/#297 abertas, #273 adiada; scanner bruto FAILURE/aceite anterior, D1–D7, rotação D4, físico/institucional/operacional pendentes. GLOBAL NO_GO produtivo. Nenhum merge/deploy.

## 2026-12-29 UTC — Lote 1: preflight de incorporação
[Registro](runs/2026-12-29_210915_UTC_LOTE1_RECONCILIACAO_PREFLIGHT_RESULT.md): migrações Central conflitantes reconciliadas em branch isolada `release/lote1-migration-preflight`, SHA 59b9534; [CI 52614013719](https://github.com/jeffaxe81/dispatch/actions/runs/52614013719) SUCCESS 2/2 (MySQL 8.4 instalação e upgrade/reaplicação), Node 3/3 PASS. Bases main intactas; análise textual identificou 10/14 conflitos Central e 7/11 Mobile antes do tratamento do journal. Pendentes reconciliação funcional e homologação do candidato combinado. GO laboratório anterior preservado; GLOBAL NO_GO produtivo.

## 2026-12-30 UTC — Lote 1: PR #328 merge e SQL recovery
[Registro](runs/2026-12-30_104726_UTC_LOTE1_CENTRAL_RECOVERY_SQL_PR328.md): merge isolado autorizado PR328 → main ce9ca9d7; 12/12 CIs pré-merge PASS. Semgrep Central 52730173884 1562/7 segurança, scanner bruto FAIL. Recovery leitura por 13 queries literais e tabela fechada; testes locais PASS, CI nova PENDING. Mobile ec244ce corrige quatro locais scanner e diagnostica API34. Nenhum deploy; GLOBAL NO_GO integral.


## 2026-12-30 — Lote 1: tratamento residual e PR
[Registro](runs/2026-12-30_LOTE1_RESIDUAL_TRIAGE_PR.md): correção de custo de regex d7489c4; Node local 4/4 após 2 falhas esperadas; CI canônica pendente. Scanner bruto FAILURE, sem supressão. PR draft, gates externos e reconciliação main pendentes. GLOBAL NO_GO.
