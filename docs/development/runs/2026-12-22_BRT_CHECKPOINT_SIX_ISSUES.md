# AXE Despacho — checkpoint das seis issues | 22/12/2026 BRT

**NO_GO — registro documental, não autorização de release.** Escopo exclusivo: consolidar pontos previamente implementados e evidências já aprovadas, sem repetir correções/testes, sem merge, deploy, alteração de gate, ativação de endpoints ou fechamento de issues. Todas as seis issues continuam abertas. Cada PASS pertence ao SHA/ambiente indicado.

## Baselines preservadas e posição observada

| Repositório | HEAD observado da integração | Último código/testes com evidência verificável |
|---|---|---|
| Central | `b58f96cf735f417a424917c408b274e8a271292b` | `5d01e5a63560d28396b8bc6be95cec94f1e7c0e9` (qualidade geral) / `85c52e86035e6e7dcd797417fd3bb19d598fdb94` (GPS/MySQL e par HTTPS fixado) |
| Mobile | `11001e0c38cce9a5a835c0db4711ea45bbc5ba9f` | `baaab293ff2e2113e0087667755ba408473bf910` |

Comparação GitHub: 5d01e5a→b58f96c (1 commit documental; 5 arquivos docs); baaab293→11001e0 (2 commits documentais; 6 arquivos docs). Nenhum workflow retornado na consulta por SHA dos HEADs documentais. Não atribuir CI de terceiro ou baseline ao novo commit. PRs de release [Central #310](https://github.com/jeffaxe81/dispatch/pull/310) e [Mobile #49](https://github.com/jeffaxe81/axe-despacho-mobile/pull/49) estavam abertas, sem merge na coleta. Central #310 tinha auto-merge preexistente habilitado; não alterado nesta sessão. Por isso este checkpoint fica em branch separada, sem PR de merge automático.

## Checklist rastreável — não confundir subtarefa PASS com aceite integral

### Mobile #4 — autenticação nativa
- [x] Correções de laboratório já registradas (PKCE, Keystore, validação de escopo e laboratório nativo). Android API 34/35/36 comprovado no par fixado abaixo.
- [x] Contenção vigente reportada: `NATIVE_AUTH_PENDING`; não liberar senha/credenciais na WebView nem contornar CORS/SameSite.
- [ ] Aceite institucional do contrato PKCE/Keystore/HTTPS, App Links, posse de dispositivo, revogação/expiração e ensaio físico independente antes do login/mutações operacionais.
- Evidência e limites: [issue #4](https://github.com/jeffaxe81/axe-despacho-mobile/issues/4#issuecomment-7974822936).

### Mobile #5 — GPS Android
- [x] Laboratório Android com ciclo de vida/GPS e ordenação em milissegundos nos três emuladores. PWA oficial com reserva durável de sequência, consentimento e revalidação, no escopo da #266.
- [x] Contenção reportada: serviço nativo sem upload operacional; PWA exige ocorrência ativa/autorização e não inicia mutações offline/segundo plano.
- [ ] Integrar serviço de foreground com autenticação nativa autorizada, parada em logout/revogação/escopo; teste físico com tela bloqueada, bateria, perda de rede, permissões e force-stop; LGPD/retention.
- [Issue #5](https://github.com/jeffaxe81/axe-despacho-mobile/issues/5#issuecomment-7974823202).

### Mobile #32 — acessibilidade
- [x] `aef497e7bf2eb2db9301a8e0ae8c673163755c6b`: estado selecionado do seletor demonstrativo Android via aria-pressed e regressão estrutural. [Quality](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51124400308) e [Android](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51124400223) SUCCESS nesse SHA.
- [ ] TalkBack em aparelho, teclado PWA, zoom, fonte grande, foco, contraste, aceite humano; VoiceOver em fase posterior. Não atribuir conformidade WCAG com base em testes estruturais.
- [Issue #32](https://github.com/jeffaxe81/axe-despacho-mobile/issues/32#issuecomment-7974823522).

### Central #253 — integração HTTPS
- [x] Rota tenant.selection já existe na composição real; não duplicar. [F06 HTTPS](https://github.com/jeffaxe81/dispatch/actions/runs/51219330656/job/158205176607) SUCCESS, Central de teste `9af04ee` e Mobile `baaab293`; login, organização autorizada, cookie Secure/HttpOnly/SameSite=Lax, aceite/início e GPS/reload/replay em Chrome e MySQL 8.4.13 descartável.
- [x] Complemento [HTTPS PWA recuperação](https://github.com/jeffaxe81/dispatch/actions/runs/51219419250/job/158205468701) SUCCESS 1/1, com CA temporária confiável sem bypass, baseline Central `85c52e8`, Mobile `baaab293`, harness `e3cd341`.
- [ ] Troca de tenant/equipe e revogação durante consulta no par oficial atualizado; homologação institucional externa com conta sintética/agente, cookie mesma origem e aceite de segurança. Manter revalidação e fail-closed.
- [Issue #253](https://github.com/jeffaxe81/dispatch/issues/253#issuecomment-7975099397).

### Central #265 — paginação de ocorrências
- [x] Candidato de laboratório `8e54d53` [Quality](https://github.com/jeffaxe81/dispatch/actions/runs/51102665738) e [MySQL](https://github.com/jeffaxe81/dispatch/actions/runs/51102665190) 2/2 aprovados conforme PR #306: 101 inserções concorrentes, ordem/IDs congelados, cursor de outro tenant/filtro negado. O predecessor cfd7a93 falhou em quatro checagens estruturais de predicados extraídos; sucessor restaurou a consulta legada sem flexibilizar testes.
- [x] Na integração oficial, rota autorizada opt-in identificada no registro da issue; flag DISPATCH_INCIDENT_SNAPSHOT_ENABLED desligada por padrão, cursor limitado (120s, 5.000 IDs, 64 snapshots/processo), sem promessa de conteúdo imutável.
- [ ] Consumir cursor no Mobile oficial com flag desligada por padrão; eliminar duplicação/omissão, respeitar filtros e invalidação por sessão/tenant/equipe; não misturar páginas nem fallback automático. Validar rota real sob concorrência/revogação. Futuro: armazenamento compartilhado e limitado, teste de reinício/troca de instância.
- Contorno: manter modo legado sem declarar consistência de snapshot; não ativar flag em ambiente não homologado. [Issue #265](https://github.com/jeffaxe81/dispatch/issues/265#issuecomment-7975186124).

### Central #266 — GPS idempotente e sequenciado
- [x] Central `64bc758` sequência persistente no serviço de GPS oficial, escopo autorizado sessão/organização/equipe/dispositivo lógico; UUID/hash/TIMESTAMP(3), histórico/auditoria/recibos na transação. `85c52e8` prova rollback após falha no INSERT final da auditoria: [R004](https://github.com/jeffaxe81/dispatch/actions/runs/51210392576) SUCCESS 37/37 MySQL 8.4.13; [Quality](https://github.com/jeffaxe81/dispatch/actions/runs/51210392484) SUCCESS 5.041/5.041.
- [x] Mobile `fa7f37e` IndexedDB reserva persistente de sequência/dispositivo, UUID e payload original; slot único RAM para retry manual, sem fallback volátil. `42a3804`/ `baaab293` ajustes/regressões de watcher; qualidade 3.812/3.812, Chromium real 64 reservas concorrentes, restart, storage indisponível/corrompido/exaurido.
- [x] Integração PWA oficial HTTPS: [teste direcionado](https://github.com/jeffaxe81/dispatch/actions/runs/51219419250/job/158205468701) confirma marcador real AXD_PWA_GPS_HTTPS_SEQUENCE_REPLAY_PASS e par Central 85c52e8/Mobile baaab293/harness e3cd341. ACK perdido pós-commit; revalidação e novo consentimento; botão real repete UUID/seq/deviceId/timestamp/payload, sem histórico/recibo/auditoria duplicados. Reload não reativa GPS; nova captura avança contador. Dados sintéticos, MySQL 8.4 real descartável e Chrome real.
- [x] **Nova confirmação** de Android no SHA `baaab293`: [51217388650](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217388650) SUCCESS tentativa 2, 4/4 jobs (APK + APIs 34/35/36), após HTTP 429 Maven da tentativa 1. Logs dos três emuladores confirmam ANDROID_MYSQL_8_4_CONFIRMED, ANDROID_GPS_MILLISECOND_ORDER_PASS, ANDROID_GPS_LIFECYCLE_PASS e ANDROID_CENTRAL_E2E_PASS com Central 85c52e8. APK log: 48/48 arquivos, 3.812/3.812 testes e BUILD SUCCESSFUL. Não equivale a ensaio físico.
- [ ] Retenção/rate limit com preservação de watermark, contrato sequenciado obrigatório para clientes legados, recuperação explícita de identidade lógica, prova de posse física, revisão LGPD, homologação independente e distribuição APK autorizada.
- Contornos: bloquear sem storage/captura válida; replay manual exato em RAM, sem persistência de coordenadas/tokens ou replay automático. [Issue #266](https://github.com/jeffaxe81/dispatch/issues/266#issuecomment-7975153698).

## CI verificada nesta coleta

| SHA | Workflow | Resultado |
|---|---|---|
| Central 85c52e8 | [Quality 51210392484](https://github.com/jeffaxe81/dispatch/actions/runs/51210392484), [R004 51210392576](https://github.com/jeffaxe81/dispatch/actions/runs/51210392576) | 2/2 SUCCESS; 5.041 testes e 37 MySQL, conjuntos distintos |
| Central e3cd341 | [HTTPS 51219419250](https://github.com/jeffaxe81/dispatch/actions/runs/51219419250) | SUCCESS 1/1; teste usa par fixado, não o HEAD Central posterior |
| Central 9af04ee | [HTTPS 51219330656](https://github.com/jeffaxe81/dispatch/actions/runs/51219330656) | SUCCESS 1/1; complemento, não somar como homologação física |
| Mobile baaab293 | [Quality 51217388682](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217388682), [Android 51217388650](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217388650) | 2/2 SUCCESS na tentativa 2; APK e emuladores 4/4, 3.812/3.812 testes |
| Central 5d01e5a | [Quality 51219538972](https://github.com/jeffaxe81/dispatch/actions/runs/51219538972/job/158206006223) | SUCCESS, logs: 445/445 arquivos, 5.048/5.048 testes, NO_GO e production_approved=false. Não equivale ao teste HTTPS do par anterior. |

Não reexecutar correções comprovadas sem regressão demonstrada. Últimos HEADs documentais não possuem execução própria retornada. Novo checkpoint muda somente documentação; CI de código não é atribuída ao seu SHA. Os commits funcionais já existem no histórico remoto; nenhum cherry-pick, merge, deploy, release, force push ou alteração de configuração foi solicitado nesta consolidação. Não tratar as seis issues como concluídas integralmente. Próximo foco: #265 integração Mobile → #253 validação restante → gates físicos/institucionais (#4/#5/#32/#266).
