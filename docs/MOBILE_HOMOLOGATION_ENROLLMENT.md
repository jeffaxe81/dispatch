# Native authentication homologation — isolated lab only

The router is absent by default and in production. Explicit test/development,
homologation flags, a disposable loopback MySQL database and a direct loopback
HTTP request are all required. No proxy, real App Link or operational bearer
authentication is enabled. The endpoint is a synthetic lab protocol, not an
OAuth provider. The Android app must not call it from WebView or production.

An authenticated agent requests a challenge for its own active team and
organization, signs the enrollment nonce, then provides the fingerprint for
independent super-administrator approval in the selected organization. The
approval and registry insertion share a transaction. Approval actor and time
are durable. An expired or duplicate enrollment fails closed: use a new
device-key enrollment after an administrator reviews the old attempt; never
reactivate a revoked key. Nonces and handles are stored as hashes only.

The system-browser authorization lab returns JSON with code/state/issuer
instead of a redirect to a real App Link. Native exchange verifies PKCE and
device possession; rotation is one-time. The session diagnostic probe
requires a short-lived (at most 60s) challenge bound to the session, operation,
principal and device. A fresh challenge supersedes the previous challenge.
The device/session/nonce row locks serialize proof consumption with rotation
and revocation. The probe exposes no operational data and does not authorize
GPS submissions or occurrence changes. Existing Central/Mobile operational
GPS, RBAC and MySQL workflows remain independent. Operational permission
checks are fresh but not yet coupled to an operational write transaction.
Before production: rate limits, audited lifecycle/cleanup, reviewed device
recovery, production-grade transport, real verified App Links, security review
and transactionally enforced live operational RBAC are mandatory.
