# Bug Fix: a new VM cannot register with a panel whose certificate comes from a private CA

- **Slug**: registration-panel-ca
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The registration uses `panelTrustHttpClient`, which trusts SCALIA_PANEL_CA_FILE as the link does.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/net/boot-report.ts` | modified | tlsHttpClient shared by mtlsHttpClient and the new panelTrustHttpClient |
| `apps/agent/src/main.ts` | modified | the panel CA is read before the registration, which runs on that client |
| `apps/agent/test/boot-report-send.test.ts` | added test | the CA reaches fetch (failed before: no such client) |

## Local Verification

- `bun test` in apps/agent: 385 pass. On OrbStack, three agents with a private panel CA registered after the fix.

## Deviations from Assessment

None.

## Follow-ups

- None.
