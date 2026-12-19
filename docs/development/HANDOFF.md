# Continuidade entre agentes
Central: jeffaxe81/dispatch. Mobile: jeffaxe81/axe-despacho-mobile. Branch exclusiva integration/master-30-frentes. Ler AGENTS.md e documentação de desenvolvimento. Atualizar referências remotas e verificar scripts reais antes de executar. Priorizar workflow Android 50501197238, MySQL 8.4 real e integração GPS. Consultar migration drizzle/0030_gps_millisecond_precision.sql e commit Mobile 214ea312fa0130f6fd8ccdd7db6a41c9689288e0. Autenticação nativa restrita ao laboratório até configuração oficial. Registrar cada execução em runs/, atualizar status e matriz, confirmar SHA remoto. Preservar main e produção.

## 2026-12-19 · atendimento em campo
[F05/F09 · ciclo de ocorrências](runs/2026-12-19_183722_UTC_F05_OCORRENCIAS.md). PASS no escopo testado: Mobile 086a2c69a7e0 (3739 testes), Central 54f22c67b340 + f2d27ff13fb7 (4840 testes e 21 no MySQL 8.4.13). Android 50524645069 PASS (APIs 34/35/36) com a Central anterior. PENDING: fluxo integrado na interface real com a nova Central e liberação institucional. Produção NO-GO. Validar o descarte do rascunho por alteração remota de revisão e o encerramento com formulário obrigatório antes do piloto.

## 2026-12-19 · PWA integrada
[AXD-TEST-000005](runs/2026-12-19_190716_UTC_F05_PWA.md) PASS em Chrome com Mobile a8afc339c3c7, Central f4cafc2e4838 e MySQL 8.4.13. Verificado o ciclo desde o aceite até a conclusão, inclusive descarte de rascunho após alteração externa. Despacho preparado pelo backend. Android nativo permanece em laboratório. Produção NO-GO. A próxima pendência é validar a conclusão com formulário obrigatório ausente e posterior regularização. O teste R004 fixa o SHA Mobile; revisar antes de avançar o pin.

## 2026-12-19 · Formulário obrigatório
[AXD-TEST-000006](runs/2026-12-19_1919_UTC_F06_FORM.md) · PASS [PWA e MySQL 8.4.13](https://github.com/jeffaxe81/dispatch/actions/runs/50528961641/job/155910890621), 21/21. HTTP 412 sem mudança de estado, revisão, evento ou auditoria de transição. Após regularização sintética e atualização, uma conclusão e uma nova auditoria.
Pendente verificar perda de resposta após a gravação, sem reenvio automático. Regularização simulada no banco. Produção NO-GO.

AXD-TEST-000007 · Mobile 6c3906a8b7735363ee5b1057cf05413a03ca9c81 · [GPS Android 34/35/36](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50529760293) PASS em emuladores com Central f47c3a9780d1. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2203-P10
[Relatório de execução](runs/2026-12-19_2203_UTC_PARALLEL10.md). Correção e 10 regressões GPS locais publicadas. Não repetir ensaio Android anterior sem mudança relevante. Próximo: executar o novo R004 de perda de ACK em Chrome/MySQL 8.4 isolado e verificar `AXD_LOST_ACK_NO_REPLAY_PASS`; confirmar pin Mobile no workflow antes do ensaio. Executar Vitest/build no SHA novo, aparelho físico e regressão concorrente restante. Login institucional continua restrito ao laboratório. Preservar main/produção.

## 2026-12-19 · AXD-20261219-2214-P10
[Relatório P10](runs/2026-12-19_2214_UTC_PARALLEL10_SECURITY.md): não repetir perda de ACK antiga nem a concorrência já homologada em R004 50546857369. Consultar execução do pin Mobile de segurança `f69858cbebee94578be93263a54dbbbd92095dc1` (R004 50547041304) e Android após correção de socket adbd `4bc827337d94812bbcba6e1002b84b3df0e2e264`/`56f1f57a42a3a46b26c73fa0bbb9f6c675fc06fa` (workflow 50546996189; verificar também HEAD documental mais recente se execução cancelada por push). Confirmar UID 2000 antes de instrumentação e logs APIs 34/35/36; sem liberar TTL nem privilégios. Verificar qualidade do novo SHA, hardware físico, login institucional e demais concorrências. Produção NO-GO.

## 2026-12-19 · AXD-20261219-2227-ADB36 — homologação concluída
[Evidência final ADB API36](runs/2026-12-19_2227_UTC_ANDROID_ADBD_API36.md). Recuperação ADB/API36 concluída com sucesso real no workflow [50547843476](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476); não repetir este escopo sem mudança relevante. Avançar apenas nas pendências de homologação do candidato Central atual com Mobile, dispositivos físicos, login institucional (manter laboratório), regressão concorrente/segurança residual e gate V1.0. Não declarar produção GO.

## 2026-12-19 · AXD-20261219-2250-P10 — pendências V1.0
[Relatório P10](runs/2026-12-19_2250_UTC_P10_REMAINING_V1.md): iniciar pelo [R004 50550078033](https://github.com/jeffaxe81/dispatch/actions/runs/50550078033) (Central 664cd793, Mobile 116c6d69), exigir resultado/erro concreto de rollback/transferência de equipe e integração Chrome/MySQL 8.4; verificar [Qualidade Central 50550078137](https://github.com/jeffaxe81/dispatch/actions/runs/50550078137). Mobile [50549999791](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50549999791) PASS 3772 testes + 15 gate e build. Não repetir ADB/emuladores já homologados ([50547843476](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476)). Se falhar corrigir exclusivamente causa comprovada, manter laboratório e gates externos não evidenciados. Branch exclusiva, main/produção preservadas.
