# Bug Fix: a non-root replica cannot read its own secrets

- **Slug**: secrets-unreadable-userns
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/contracts/src/replica-unit.ts` | modified | secrets Volume `ro,Z,idmap`; SECRETS_MOUNT accepts `,idmap` |
| `packages/contracts/test/replica-unit.test.ts` | added test | the mount is idmapped and the unit has no key problem (failed before) |

## Local Verification

- The new test failed before the change; contracts: 23 pass. Existing assertions (`toContain("…:ro,Z")`, `"…:ro"`) hold.
- OrbStack: the consumer reads /run/secrets/DATABASE_URL and reaches the database (see the e2e evidence).

## Deviations from Assessment

None.
