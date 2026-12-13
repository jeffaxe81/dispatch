# AXE Dispatch — M07–M09 integration acceptance

Status: development candidate; NOT approved for production.

## Implemented evidence

- Central `b3c85395422f`: isolated temporary report publication.
- Central `5dac49104d07`: report writer regression cases (concurrency, symlink, cleanup, JSON).
- Central `911d4a9cf048`: reject ambiguous artifact paths.
- Mobile `511fab2828c8`: per-status pagination validation.
- Mobile `c221a3ad1c15`: pagination regression cases.
- Mobile `6da129a788e2`: session epoch regression cases.

These commits establish implementation, not passing test results.

## Mandatory acceptance gates

- [ ] Frozen dependency installation, type checking, unit tests and build for both repositories.
- [ ] R7.6.4 dependency and lockfile reconciliation.
- [ ] Recovery container build and isolated smoke test.
- [ ] Synthetic encrypted backup and restore; verify hashes, table counts and storage references.
- [ ] Inject restore failures; quarantine partially restored destinations and verify retry procedure on a fresh isolated target. Never retry against a nonempty target.
- [ ] Verify report concurrency, symlink rejection and temporary plaintext cleanup.
- [ ] Central/Mobile contract, authorization, session revocation and pagination tests.
- [ ] Android build, device/emulator and integrated operational validation.
- [ ] Independent security review and documented rollback, RPO/RTO and release approval.

## Execution notes

Use Node 24 and the repository-pinned package managers. Central: `pnpm install --frozen-lockfile`, `pnpm exec vitest run server/recovery/cli.test.ts`, `pnpm check`, `pnpm test`, `pnpm build`. Mobile: `npm ci`, `npx --no-install vitest run src/lib/teamSnapshot.test.ts src/lib/sessionEpoch.test.ts`, `npm run check`, `npm test`, `npm run build`. Run only in isolated test environments. Record actual commit SHAs, exit codes, logs and artifacts. No production credentials or data.

## Release decision

Pending. No merge or deployment is authorized by this document. A failed or unavailable CI run is not a pass. Local or independent runner evidence may be collected for review.
