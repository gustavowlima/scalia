# Bug Fix: the panel link keeps the certificate it read at start

- **Slug**: link-stale-identity
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/net/identity.ts` | modified | `identityChanged(path, every)` |
| `apps/agent/src/main.ts` | modified | `withIdentity` wraps the link, the log push and the metrics push; `IDENTITY_POLL` 10 s |
| `apps/agent/test/identity-watch.test.ts` | added test | ends on a change, not before |

## Local Verification

- `bun test` in apps/agent → 395 pass.
- OrbStack w2: re-enrollment at 12:03:51, link back and boot report accepted at 12:04:01, with no restart of agent-net
  (NRestarts 0). Before the fix, the link stayed down until a restart.

## Deviations from Assessment

None.
