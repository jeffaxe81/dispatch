# Lote 1 — F284: correção do cenário de replay por sessão

Base Central 812de3a59cc6aae92d6ae3eb2598b6ac805838e8, branch integration/master-30-frentes. Mobile 33414e4b41fd172080fbfcfff4c176faef42ac19 preservado.

## Evidência remota
- R004 52482869079: 42/43, FAIL em pwaCase, linha 1711 (409 esperado pelo isolamento, teste esperava 200). Os marcadores F284 RECEIPT_SCHEMA e DURABLE_REPLAY passaram. O teste de recuperação HTTP imediata da fila e o CAS de novo UUID chegaram a passar antes da asserção de replay histórico.
- Qualidade 52482869098, cursor PWA 52482869092 e autenticação MySQL 52482869153 SUCCESS.
- Scanners 52482869070: FAIL, 12 Gitleaks, 3 Checkov e 11 apontamentos de categoria security do Semgrep; números consistentes com o aceite anterior, sem afirmar identidade individual ou rotação externa comprovada.
- Mobile qualidade 51716270489 e APK Android 51716270463 SUCCESS no SHA vigente.

## Diagnóstico e correção
O primeiro recibo usava a sessão sintética dispatchSession, distinta da sessão HTTP autenticada. O hash de sessão participa da comparação do recibo; o 409 é correto e não deve ser relaxado. Ajustado apenas o ensaio para criar o recibo histórico com a identidade verificada do cookie de laboratório, garantindo JTI distinto da sessão sintética. Adicionada asserção explícita de conflito com outra sessão válida do mesmo agente. Nenhuma alteração nos controles de produção, endpoint, gate, armazenamento ou regra de recibo.

## Verificação
13/13 testes puros do protocolo em Node 24 (adaptação temporária de imports; sem execução MySQL local). git diff --check PASS. R004 MySQL e demais CIs do novo SHA ainda PENDING. Não declarar a F284 encerrada: falta integração da fila à interface real e Android, e homologações externas. #266/#297 abertas; #273 sem gateway IA. GLOBAL NO_GO, sem merge/deploy.
