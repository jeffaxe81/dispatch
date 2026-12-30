# Lote 1 — deliberação de liberação técnica (somente laboratório)

## Candidato rastreável
- Central `1ed595fe5656b361858ea78f15ecb5d4e5302015`; main preservada `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`.
- Mobile `b54be0ec7fc854e18ed17f4c5a96cb3c911d1727`; main preservada `e1cc3738fbe33140b11e629238a812491c754f5f`.
- Branch de trabalho: `integration/master-30-frentes` em ambos; nenhuma alteração de runtime nesta deliberação.
- APK debug de laboratório (não operacional): [artefato 18174888301](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774/artifacts/18174888301), archive ZIP SHA-256 `d578059e7f25d08278ab863973729d32837eb6abaec835cd0fd0d070e6378c0c`, expiração 2027-01-05 19:16 UTC. Não confundir digest do ZIP com digest do APK.

## Evidências
| Gate | Resultado | Rastreabilidade |
|---|---|---|
| Central qualidade | PASS 5231/5231 (466/466 suítes) | [52591760573](https://github.com/jeffaxe81/dispatch/actions/runs/52591760573) |
| Central PKCE/device/sessões MySQL 8.4 | PASS | [52591760517](https://github.com/jeffaxe81/dispatch/actions/runs/52591760517) |
| Mobile qualidade | PASS 3885/3885 (53/53 suítes) | [52594047816](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047816) |
| R004 F284 PWA/MySQL, perdido ACK, recarga/replay manual | PASS 44/44 no par de runtime a6671455 / 3c2f2ba, sem alteração funcional posterior | [52556054798](https://github.com/jeffaxe81/dispatch/actions/runs/52556054798) |
| Android API35 | PASS APK/integração, GPS e isolamento F284 | [162744082361](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774/job/162744082361) |
| Android API36 | PASS APK/integração, GPS e isolamento F284 | [162744082440](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774/job/162744082440) |
| Android API34 primeira tentativa | FAIL GPS_RELAUNCH_UNSTABLE após permission_loss; MySQL/ordem ms/bateria/force_stop PASS; exit-info sem correspondência, causa não comprovada | [162744082374](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774/job/162744082374) |
| Android API34 tentativa 2, mesmo SHA | PASS integral; smoke, MySQL 8.4, ordenação ms, bateria, force_stop, permission_loss, ciclo GPS, isolamento F284 e E2E Central. Workflow 52594047774 tentativa 2 SUCCESS, 4/4 jobs. | [162794321583](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52594047774/job/162794321583) |
| Scanners #297 | FAILURE bruto; mesmos 12 Gitleaks históricos, 3 Checkov e 1566 Semgrep (11 de segurança); classificação/aceite do dono previamente registrado, nenhuma supressão | [52591760574](https://github.com/jeffaxe81/dispatch/actions/runs/52591760574) |

## Decisão
**GO para distribuição e testes do candidato de laboratório do Lote 1** (matriz 3/3, candidato fixado acima), por solicitação do mantenedor. Implementação/validações laboratoriais pertinentes entregues; sem aceitação integral de issues ou liberação de produção. A falha intermitente da primeira tentativa permanece registrada: o reteste exclusivo, no mesmo SHA, passou sem modificação de runtime, sem relaxamento de critérios e sem repetição dos jobs aprovados. Não declarar causa-raiz corrigida nem estabilidade física comprovada. Em nova reincidência, reabrir diagnóstico da instabilidade e suspender nova liberação do candidato afetado até evidência. O novo HEAD exclusivamente documental preserva a identidade dos artefatos homologados; não equivale a novo build.

- #266: validações de GPS persistente, sequência, concorrência, quotas, escopo e autorização cobertas em laboratório conforme registro anterior; D1–D7 (retenção, LGPD, atribuição de legado, limiares institucionais) e aceite físico/operacional ainda pendentes. Não expurgar e não fechar issue.
- #273: gateway IA do cliente adiado; não implementar, não ativar.
- #297: scanner bruto permanece FAILURE; aceite de política anterior não é verificação independente de rotação D4 nem aprovação de produção. Verificar rotação externa, homologações institucional, física e operacional independente; não fechar issue.
- F284: opt-in PWA em loopback, janela do recibo 24 h sem expurgo, TTL 15 min/limite 10, transições de ocorrências somente, UUID persistente e confirmação manual/revalidação de sessão/escopo. APK nativo continua prévia técnica; sem fila/login operacional.
- Sem domínio institucional HTTPS/App Links ou operação real homologada. **GLOBAL NO_GO produtivo**, sem merge, deploy, grants ou migrations produtivas.
