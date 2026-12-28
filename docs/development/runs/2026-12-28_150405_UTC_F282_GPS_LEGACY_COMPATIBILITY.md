# F282 / #266 — compatibilidade GPS legada e correção do gate F281

UTC 2026-12-28 15:04:05. Central integração `20262ff417d83dcd44da6faf814cba3f7dc9ddef` → `c92c44586270185eaf4d3ff9d29ff5a7330b2985`. Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19`, sem patch; main Central `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`; main Mobile `e1cc3738fbe33140b11e629238a812491c754f5f`. Branch exclusiva integration/master-30-frentes. GLOBAL NO_GO.

## F281 — falha comprovada e correção mínima

Qualidade [52314528083/job 161793410380](https://github.com/jeffaxe81/dispatch/actions/runs/52314528083/job/161793410380) FAIL: 5146/5147, 455/456 arquivos. `server/ciWorkflowConfig.test.ts` esperava exatamente 11 comandos, mas o step anterior F281 acrescentou o 12º. TypeScript e security:check passaram; teste F281 CI, build e Docker foram pulados. Scanners independentes [52314528084](https://github.com/jeffaxe81/dispatch/actions/runs/52314528084) FAIL; gate continua bloqueado. Não confundir o diagnóstico da regressão da configuração com os achados dos scanners.

Correção em `server/ciWorkflowConfig.test.ts`: exigir os 12 comandos na ordem exata, incluir a prévia de retenção antes do build, conservar a validação Docker e todos os demais guards. Nenhum step removido; workflow, manifests e runtime intactos. Reprodução local por extração da função do teste real, adaptação das asserções para Node e parse PyYAML do YAML exato: RED 12 != 11, GREEN 1/1. Node 24.24.0; não é execução Vitest. Prévia F281 7/7 Node/SQLite somente leitura novamente. A suíte completa local não executou: ausência de manifesto/checkout/depêndencias; não contornar TLS. CI real PENDING.

## Inventário estático F282 (candidatos, não frota instalada)

| Cliente/versão no repositório | Comportamento no código | Aceite |
|---|---|---|
| Central web 2.19.0-rc.1, hook `client/src/hooks/useAgentLocation.ts` | request legado sem captureId/sequence/deviceId; intervalo de 20s, não reenvia automaticamente | manter enquanto contrato vigente |
| Mobile 0.1.0, PWA / fluxo de campo do app `src/hooks/useFieldLocation.ts`, `src/lib/gpsSequence.ts` | contexto de incidente autorizado exige UUID e sequência IndexedDB; reserva antes de POST, falha fechada sem fallback; preserva UUID/sequence no retry manual | manter |
| Mobile compatibilidade sem incidente verificado | ramo legado do hook não cria recuperação confirmada; Central exige posse individual efetiva, não inferir autorização do cliente | não habilitar acesso novo |
| Central backend `routers.ts`, `tenantAwareAppRouter.ts`, `dbLegacy.ts` | campos opcionais para compatibilidade; valida combinação completa, escopo sessão autenticada/organização/equipe; depois de adoção da sequência recusa downgrade no mesmo escopo | contrato atual preservado |
| APKs/instalações institucionais, integrações externas | versão instalada e quantidade não comprovadas pelos manifests | PENDING inventário com responsável, sem telemetria nova ou dados pessoais |

A política já teve prova histórica de sequência, replay, recusa de downgrade, legado inicial e autorização: R004 52235658951 (39/39 real) e GPS HTTPS 51219419250 (1/1, SHA histórico, Chrome/MySQL). Não repetir manualmente esses testes nem extrapolar ao HEAD atual.

## Novos cenários F282 no R004 real

Lacuna de cobertura: a prova anterior de admissão/revisão não verificava o ciclo combinado de sessão renovada, revogação e troca de equipe autorizada após adoção da sequência. Ampliado o teste existente em `server/r004SessionRevocation.integration.test.ts`, sem mudar o serviço:

- Revogada sessão que já adotou sequência, negar novo legado e novo sequenciado; histórico, recibos, auditoria e watermark invariantes.
- Nova sessão registrada no mesmo vínculo, primeiro POST legado aceito, adoção de sequência 1 em outro escopo, downgrade posterior negado; preservar recibo anterior e contagens.
- Troca de equipe de fixture por atualização do vínculo e serviço real de substituição de perfil (revoga sessões); rejeitar sessão antiga e equipe anterior, não escrever no alvo antes da autorização; com sessão nova, primeira captura legada e adoção de sequência permitidas, downgrade negado. Confirmar histórico, recibo, auditoria e invariância do escopo anterior.
- Marcador `AXD_GPS_LEGACY_SESSION_TEAM_SCOPE_PASS` somente ao fim das asserções. Escopo real é schema R004 isolado MySQL 8.4, loopback, sem migração produtiva.

Sintaxe TypeScript transformada com stripTypeScriptTypes e checada por node --check nos 2 arquivos: PASS (não typecheck). Sem MySQL/Docker local, casos novos **PENDING**, sem fingir RED/GREEN de integração. Ambos arquivos publicados e relidos iguais. SHA256 R004 `0dfb800eec51866f1a0dd48d5c40751d070f8db154b67e61754e9bb0e90b3217`; qualidade `bb85f985b2c605d6b35edbece87808b1958ab14c2465e276f5148fcc21664bb9`.

## CIs e próximo passo

- [Qualidade 52321610484](https://github.com/jeffaxe81/dispatch/actions/runs/52321610484), [R004 52321610468](https://github.com/jeffaxe81/dispatch/actions/runs/52321610468), [Scanners 52321610376](https://github.com/jeffaxe81/dispatch/actions/runs/52321610376) na fila na coleta. Reconciliar run efetivo em caso de cancelamento por documentação. R004 mantém o Mobile pin do workflow; não é evidência do Mobile HEAD.
- F281 parcial, prévia sem expurgo; MySQL e política institucional ainda pendentes.
- F282 parcial: inventário estático e casos adicionais preparados, homologação R004 e levantamento de versões instaladas pendentes. Não exigir sequência universal sem decisão e migração aprovadas. Nenhuma alteração de contrato, runtime, autorização, dados ou produção.
- F283: definir perfil de carga/SLA e WAF com responsáveis; F284 contrato offline durável separado da #326; F285 aceite institucional e físico. #266/#297 abertas; #273 adiada sem gateway IA. #326 não reabrir sem regressão; sem merge/deploy.
