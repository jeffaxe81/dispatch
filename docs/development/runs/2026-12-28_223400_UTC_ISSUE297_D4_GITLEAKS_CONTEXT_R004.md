# #297 F07 D4 — inventário contextual dos 12 sinais e proteção do R004

Data UTC: 2026-12-28. Escopo: Central `integration/master-30-frentes`, baseline `304f420f4903ea174b90f73032ba913045765d3a`, correção `1efad60b92a8c96e3ff1423be5da72778697afc6`. Main `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`, Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19`, Mobile main `e1cc3738fbe33140b11e629238a812491c754f5f`; preservados. D4 autorizada em [decisão anterior](2026-12-28_CICLO1_297_D4.md). GLOBAL NO_GO.

## Inventário sanitizado por localização

Fonte: [scanners 52399199351](https://github.com/jeffaxe81/dispatch/actions/runs/52399199351), Gitleaks job 162083035963. Regra `generic-api-key` em cada linha. Inspeção dos trechos históricos no SHA exato, sem divulgar ou testar valores. IDs GL-nn identificam registros locais por localização; **não** são fingerprints fornecidos pelo scanner. A classificação é pelo código/contexto da linha, não comprovação de validade em provedor.

| ID | Commit / caminho:linha | Contexto identificado | Situação no código atual / responsável sugerido |
|---|---|---|---|
| GL-01 | `268f5f6` · `.github/workflows/v1-gps-retention-mysql.yml:27` | Root de MySQL 8.4 de laboratório F281 | Removido do candidato por `b785adb`; laboratório/DevSecOps |
| GL-02 | `9809e07` · `.github/workflows/manual316-captures.yml:19` | Root de serviço MySQL descartável, runner hospedado | Fixo na baseline; próximo tratamento DevSecOps |
| GL-03 | `9c6af29` · `.github/workflows/incident-cursor-pwa-https.yml:20` | Mesmo contexto, homologação cursor | Fixo na baseline; próximo tratamento DevSecOps |
| GL-04 | `f6b7e9a` · `.github/workflows/tenant-pwa-https.yml:20` | Mesmo contexto, homologação tenant | Fixo na baseline; próximo tratamento DevSecOps |
| GL-05 | `e3cd341` · `.github/workflows/gps-pwa-https.yml:20` | Mesmo contexto, homologação GPS | Fixo na baseline; próximo tratamento DevSecOps |
| GL-06 | `bedba24` · `.github/workflows/r004-mysql-homologation.yml:25` | Mesmo contexto, homologação R004 | Removido no candidato `1efad60b`; laboratório/DevSecOps |
| GL-07 | `44f6ab1` · `server/integrationOutbox.mysql-homologation.ts:746` | leaseToken de fixture em teste que espera rejeição de claim | Linha ainda presente; QA/segurança confirmar classificação, não token de provedor demonstrado |
| GL-08 | `40e3c78` · `server/dbLegacy.ts:2318` | Criação de registro simulado; encryptedPayload null, active false, simulationOnly true | Mesma invariância observada na função atual; backend/segurança |
| GL-09 | `70ad557` · `server/_core/env.test.ts:23` | Fixture de validação de configuração de runtime | Linha histórica ainda presente em teste; QA/segurança |
| GL-10 | `9d95935` · `server/_core/env.test.ts:22` | Fixture histórica de validação de configuração | Linha histórica não encontrada literalmente no arquivo atual; QA/segurança |
| GL-11 | `70ad557` · `server/localAuth.integration.test.ts:138` | Senha propositalmente recusada em teste de bloqueio de login | Linha ainda presente em teste; QA/segurança |
| GL-12 | `210830e` · `server/db.ts:2212` | Mesma instrução de simulação de GL-08 | db.ts atual reexporta dbLegacy; sem payload ativo neste caminho; backend/segurança |

Os seis apontamentos YAML têm duas classes de igualdade de literal de root MySQL (GL-01 separada; GL-02–GL-06 idênticas entre si). GL-08 e GL-12 são a mesma instrução histórica, não duas credenciais demonstradas. 6 configurações descartáveis + 4 fixtures + 2 registros simulados = 12 localizações, não 12 credenciais únicas/ativas. Não se confirmou acesso a provedores, reutilização externa ou validade institucional. Zero rotações/invalidações institucionais verificadas; manter D4 em acompanhamento e a confirmação com os responsáveis. Não suprimir scanners, editar histórico ou publicar segredos.

## Correção incremental R004

`.github/workflows/r004-mysql-homologation.yml`: substituir configuração fixa do serviço descartável por valores aleatórios independentes e mascarados, porta efêmera exclusivamente 127.0.0.1, prontidão autenticada no schema/usuário exclusivos, ambiente das duas URLs de teste consistente, remoção via EXIT; não gravar valores no GITHUB_ENV. Preservar gatilhos, ref/SHA, Mobile pin, permissão read-only do Git, testes e marcadores. `server/r004PwaPin.test.ts`: regressão estrutural para não reintroduzir senha fixa/porta não isolada e preservar o caminho de prova real.

## Evidência
- RED/GREEN local por YAML e bash -n, invariantes do workflow, comandos/guards originais e diff --check; Docker indisponível localmente, sem substituir MySQL por mock.
- [R004 52399849732](https://github.com/jeffaxe81/dispatch/actions/runs/52399849732) job 162085222790 SUCCESS **42/42**, MySQL 8.4 real; `AXD_GPS_LEGACY_SESSION_TEAM_SCOPE_PASS`, `AXD_SESSION_REVOCATION_LOOKUP_PASS`, `AXD_SESSION_REVOCATION_PURGE_PASS`, `AXD_LOST_ACK_NO_REPLAY_PASS`, ownership e PWA. Marcador `AXD_PWA_CANDIDATE_PAIR_PASS`: Central `1efad60b92a8c96e3ff1423be5da72778697afc6`, Mobile pin `aef497e7bf2eb2db9301a8e0ae8c673163755c6b` (não HEAD Mobile atual).
- [Scanners 52399849674](https://github.com/jeffaxe81/dispatch/actions/runs/52399849674) FAILURE por achados; Gitleaks 12 mesmas localizações históricas, Checkov 3 e Semgrep 1566 (11 segurança, 303 boas práticas, 123 correção, 1129 portabilidade; 1485 arquivos), zero erros técnicos; sem aumento das contagens.
- [Qualidade 52399849723](https://github.com/jeffaxe81/dispatch/actions/runs/52399849723) SUCCESS; job 162085307099 Vitest 5.179/5.179 (460 arquivos), Node 8/8 + 5/5 + 7/7, TypeScript, build e empacotamento Docker; diagnóstico e recuperação SUCCESS, proposta R7 SKIPPED.
- Qualidade 52399199324 do commit documental anterior CANCELLED por concorrência; não usar como PASS. [Comentário #297](https://github.com/jeffaxe81/dispatch/issues/297#issuecomment-8166510390).

## Próxima ação
Quatro workflows GL-02–GL-05 ainda com valores fixos laboratoriais: têm duas referências ao mesmo endpoint MySQL via job.services, com teste principal isolável (manual316, incident-cursor, tenant PWA, GPS PWA). Aplicar padrão homologado R004 em lote sem trocar os SHAs fixados nem eliminar provas de navegador; homologar cada workflow real. Preservar decisões D3 (inputs explícitos) e residual Checkov/Docker ARG já mitigado. F284 D8–D11 aguardam aceite específico; F285 externo. #297/#266 abertas, #273 adiada, #326 não reabrir sem regressão. Sem merge, deploy, expurgo ou mudança de runtime. GLOBAL NO_GO.
