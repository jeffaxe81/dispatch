# AXD-20261219-2227-ADB36 — Evidência final compartilhada

## Adendo conclusivo — homologação real do Android (19/12/2026, 22:37 UTC)
Workflow [50547843476](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476), Mobile `a8fa8066da42034704128e39e1a83af3175bbe17`, Central fixada `f47c3a9780d1858d9b712bd9e6d769548e494233`, MySQL 8.4.13 (imagem 8.4.13.1-1.el9). Todos os quatro jobs concluídos com success (consulta direta GitHub).

| Job | Evidência de integração / relógio | Estado |
|---|---|---|
| [155970007594 APK](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476/job/155970007594) | ANDROID_ADBD_UID_TRANSITION_CHECK_PASS; 3760 testes PASS; BUILD SUCCESSFUL 22:29:52 UTC | PASS |
| [155970744551 API34](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476/job/155970744551) | UID confirmado 22:33:01 UTC; offset 0 → 7 s; E2E PASS e gate verificado 22:33:42 UTC | PASS |
| [155970744557 API35](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476/job/155970744557) | UID confirmado 22:33:15 UTC; offset -1 → 6 s; E2E PASS e gate verificado 22:34:07 UTC | PASS |
| [155970744601 API36](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50547843476/job/155970744601) | UID confirmado 22:36:43 UTC; offset -1 → 7 s; E2E PASS 22:37:20 UTC e gate verificado 22:37:22 UTC | PASS |

Os três jobs emitiram `ANDROID_CENTRAL_ADBD_SHELL_UID_CONFIRMED`, `ANDROID_GPS_MILLISECOND_ORDER_PASS`, `ANDROID_GPS_BATTERY_TRANSITION_PASS`, `ANDROID_GPS_INTERRUPTION_PASS force_stop`, `ANDROID_GPS_INTERRUPTION_PASS permission_loss`, `ANDROID_GPS_LIFECYCLE_PASS`, `ANDROID_CENTRAL_E2E_PASS` e `ANDROID_CENTRAL_E2E_EVIDENCE_VERIFIED` com API correspondente. A API 36 efetivamente exigiu alinhamento do relógio e retorno de privilégios, passou o gate de UID e completou integração/GPS. A falha original `adb unroot: closed` (50545606842/job/155964035487) não voltou a interromper o ensaio. Correção de recuperação ADB no laboratório: HOMOLOGADA no escopo dos emuladores API 34/35/36.

Requisitos AXD-REQ-000002/000003: PASS no escopo do ensaio; preservada a distinção entre emulador real e dispositivo físico. Não equivale a homologar uso de autenticação institucional, dispositivos físicos, todas as funções do candidato Central mais recente ou produção. Nenhuma nova falha; zero mudanças funcionais neste acompanhamento, sem repetir ensaios manualmente. Gate V1.0 mantém NO-GO até pendências restantes. Branch exclusiva `integration/master-30-frentes`; sem merge/deploy.
