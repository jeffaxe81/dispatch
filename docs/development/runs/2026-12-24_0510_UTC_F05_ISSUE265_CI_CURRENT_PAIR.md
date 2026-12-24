# F05 — #265: homologação HTTPS do candidato atual

Coleta: 24/12/2026 BRT / UTC. Central branch `integration/master-30-frentes`, baseline `1bbb5655be577c1c4f1fcb1d5c88bf74fc2cfe37`. Mobile HEAD `8646a4f5a6c6de267981eee03536755d2ee3f1a9` (documental; código `310dc71d6b10325cc684e16c2dc600c3748dfecc`).

## Fechamento dos testes anteriores

- Central [Qualidade 51486829439/job 159112629764](https://github.com/jeffaxe81/dispatch/actions/runs/51486829439/job/159112629764) SUCCESS no candidato `4b2f5acbe07d5e95f0f7d69390e257997da98233`: 447/447 arquivos, **5065/5065 testes**, pager 12/12, build e build Docker; diagnóstico e recuperação SUCCESS, proposta dependências SKIPPED.
- Mobile [Qualidade 51485123793](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123793) SUCCESS; [Android 51485123716](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123716) SUCCESS nos quatro jobs (APK e emuladores API 34/35/36). Logs dos jobs 159110903118, 159110903005 e 159110903025 confirmam ANDROID_EMULATOR_SMOKE_PASS, cold-start, AndroidKeyStore P-256, retorno home, lock e force-stop. APK laboratório apenas; não comprova TalkBack físico, GPS real ou autorização operacional.

## Falha de homologação comprovada

O workflow `.github/workflows/incident-cursor-pwa-https.yml` existia com pins históricos Central `685e004` e Mobile `28d40d6`, e paths somente do harness e workflow. As duas correções recentes do pager (invalidação e capacidade) executaram Qualidade, não o contrato real HTTPS/MySQL. Reexecutar o workflow antigo não exercitaria o código corrigido.

## Correção

Commit `149f32731f31d0a11a262a845de634d87d4a9051`: workflow exclusivamente na branch autorizada, agora testa exatamente o SHA que disparou o run (`github.sha`, confirmado antes/depois), com harness e Central no mesmo checkout; pin Mobile `310dc71d6b10325cc684e16c2dc600c3748dfecc` já aprovado. Paths incluem pager/testes, validação, serviço/router, probe, migrações e lockfile/manifests. Removida a cópia de harness para checkout histórico, preservados MySQL 8.4 descartável, CA confiável sem bypass, browser real, os quatro marcadores de aceite, verificação de git diff, permissões contents:read e flags apenas de laboratório. Não modifica código de produção, flags operacionais ou dependências. Pin Mobile deve ser atualizado para novo candidato revisado quando necessário.

Validação estática local via PyYAML: antes, pager não correspondia a paths e Central fixo no SHA antigo; depois, pager dispara, SHA Central do run, pin Mobile atual, guard de branch e quatro marcadores mantidos. PASS na validação estrutural. [Nova CI HTTPS 51515338480/job 159206206286](https://github.com/jeffaxe81/dispatch/actions/runs/51515338480/job/159206206286) em execução na coleta. Não declarar homologação do novo par antes dos marcadores reais.

## Gates

Main Central `288f6addecc72296ebfc802a0d4dafbdeade29b5` e Mobile `e1cc3738fbe33140b11e629238a812491c754f5f` preservadas. Não há merge/deploy. #265 permanece com store por processo, validação de capacidade externa/multi-instância e aceite institucional pendentes; #4/#5/#32 aguardam requisitos físicos/externos; #253/#266 aguardam homologação operacional. **NO_GO produção**.

## Adendo: CI HTTPS concluída

[51515338480/job 159206206286](https://github.com/jeffaxe81/dispatch/actions/runs/51515338480/job/159206206286) **SUCCESS**, 1/1 teste de integração, certificado validado, MySQL 8.4 e browser real. Logs em 24/12/2026 05:11 UTC:
- AXD_265_FROZEN_201_INSERT_101_PASS
- AXD_265_CURSOR_SCOPE_TAMPER_PASS
- AXD_265_FRESH_302_PASS
- AXD_265_REVOKE_BETWEEN_PAGES_PASS
- AXD_265_CURSOR_HTTPS_PASS
- AXD_265_HTTPS_PAIR_PASS central=149f32731f31d0a11a262a845de634d87d4a9051 mobile=310dc71d6b10325cc684e16c2dc600c3748dfecc harness=149f32731f31d0a11a262a845de634d87d4a9051

Gate de laboratório #265 reconfirmado no candidato corrigido. A capacidade específica foi validada em 12 testes do pager; não houve ensaio real multi-instância/carga ou aceite externo. Sem merge/deploy. NO_GO.
