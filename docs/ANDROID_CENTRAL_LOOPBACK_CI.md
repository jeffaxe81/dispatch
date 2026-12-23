# Android / Central loopback CI fixture

`scripts/security/android-central-loopback-fixture.ts` is a standalone **CI only** fixture.
It requires the existing mobile homologation gate, `NODE_ENV=test`, `CI=true`,
`AXE_ANDROID_E2E=1`, disposable MySQL 8.4 database and an ephemeral random 32-byte
hex capability. The HTTP listener binds exclusively to 127.0.0.1:18765. Every
request requires the capability; forwarded headers and non-loopback Host values
are refused by the existing gate. On an emulator use adb reverse only.

Browser enrollment/approval/authorization and the existing cookie-authenticated
GPS tRPC calls are exercised by a narrow fixture broker with real signed local
sessions. Cookies never leave the host. Native exchange, challenge, probe and
rotation use the actual Central endpoints and Android Keystore proofs. The
fixture can withdraw the synthetic team, revoke its device and intentionally
drop a committed GPS acknowledgement. Evidence returns counts only.

This listener is not part of the product server or installation. Use only a fresh
disposable database service container per API matrix job. Do not use operational
credentials, real location data, production App Links or production databases.
The GPS path remains cookie-authenticated; no native operational API is enabled.
