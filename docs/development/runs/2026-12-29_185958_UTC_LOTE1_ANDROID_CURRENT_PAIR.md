# Lote 1 — reconciliação F284 e fixture Android do candidato atual

Data: 29/12/2026 18:59 UTC. Branch exclusiva `integration/master-30-frentes`.
Central de referência `a6671455b13ce664ecf532b58c376e3bbd24e35b`; Mobile `2a626a5fc9de8dd71c6ff0418d0eb806f5055ffa`.
Main observadas: Central `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`; Mobile `e1cc3738fbe33140b11e629238a812491c754f5f`. Não houve clone local neste executor: leituras/escritas pela API GitHub e avanço fast-forward com SHA esperado.

## Evidência confirmada (logs e jobs oficiais)

| Gate | Evidência | Resultado |
|---|---|---|
| Central R004 | [52556054798/job 162610665674](https://github.com/jeffaxe81/dispatch/actions/runs/52556054798/job/162610665674) | PASS 44/44; AXD_F284_MOBILE_MYSQL_UI_PASS e AXD_F284_CANDIDATE_PAIR_PASS central=a6671455b13ce664ecf532b58c376e3bbd24e35b mobile=3c2f2baf9f1011b543545bbb70d9471a413256af |
| Central qualidade | [52556054867](https://github.com/jeffaxe81/dispatch/actions/runs/52556054867) | PASS 5231/5231, 466 arquivos, build/recuperação/Docker; job condicional de proposta de dependências skipped |
| Mobile qualidade | [52555451298/job 162608549072](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52555451298/job/162608549072) | PASS 3885/3885, 53 arquivos, AXD_F284_PWA_LOOPBACK_MISSING_ACK_REPLAY_PASS; comparação 3c2f2ba..2a626a5: somente CI, testes e documentação |
| APK/Android | [52555451307](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/52555451307) | PASS 4/4; APIs 34, 35, 36, ANDROID_CENTRAL_E2E_EVIDENCE_VERIFIED em cada ambiente, **Central c7920f594037e6207a55afa5c160e180cfa820f9**, não HEAD atual |
| Scanners | [52556054776](https://github.com/jeffaxe81/dispatch/actions/runs/52556054776) | FAILURE: Gitleaks 12 históricos, Checkov 3, Semgrep 1566 (11 segurança; 303 best-practice, 123 correctness, 1129 portability), zero erros técnicos |

A regressão extra no-replaceall foi eliminada (1567 -> 1566), sem supressões. A contagem e famílias de segurança coincidem com [triagem/aceite do dono](2026-12-28_LOTE1_297_SCANNER_ACCEPTANCE.md); aceite de política não substitui a verificação externa de rotação (não foi verificada independentemente nesta rodada). F07 permanece FAILURE e #297 aberta.

## Lacuna residual comprovada por inspeção, não por falha de CI

Matriz Android ainda fixada na Central histórica. A Central candidata passou a exigir que a coleta GPS esteja vinculada a uma ocorrência aceita, com responsável individual, assignment aceito e tenant explícito (`activeGpsIncidentRows` / `decideGpsIncidentAuthorization` em server/dbLegacy.ts). O broker de CI `scripts/security/android-central-loopback-fixture.ts` cria equipe e agente, mas não cria nenhuma dessas três linhas; sem adequação, a nova autorização recusaria o cenário positivo. A prova antiga permanece válida para o par antigo.

Correção exclusivamente no fixture descartável: transação de semeadura de uma ocorrência sintética aceita, com agente responsável, escopo de organização e assignment aceito. Não muda endpoint, código de produção, RBAC, gates, coordenadas de teste, consentimento, resposta ou lógica de replay. Comparação local RED estrutural (5 pré-condições ausentes) / GREEN (5 presentes e status aceito em ambos); preservação byte a byte da seção a partir da criação de sessões; Node 24 stripTypeScriptTypes + node --check ESM PASS e git diff --no-index --check PASS. Não houve MySQL/Android local neste executor. Revalidar todos os gates Android no pin do novo commit Central, sem afirmar que o cenário F284 offline foi executado no APK (a prova F284 acima é PWA opt-in).

## Continuidade

- F281–F283: preservar provas laboratoriais e não efetuar expurgo; D1–D7 institucionais pendentes.
- F284: integração PWA real + MySQL e regressão complementar aprovadas no par documentado; confirmação manual e opt-in mantidos. APK nativo específico F284 não homologado; não ativar modo operacional.
- Atualizar pin Android apenas na integração Mobile, com mesmas asserções e matriz; aguardar execução no novo par.
- #266/#297/#273 abertas; #273 gateway IA não implementar. Homologação física, institucional e operacional independente, identidade/HTTPS externo, autorização de retenção, validação externa D4 pendentes.
- GLOBAL NO_GO: sem merge/deploy, sem redução de gates, sem Lote 2.
