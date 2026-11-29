# Bug Fix: domain add prints the whole record line as the TXT value

- **Slug**: domain-txt-value
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/cli/src/rpc-client.ts` | modified | value = the text after " TXT " |
| `apps/cli/test/service-commands.test.ts` | added test | the fake answers the panel's record line for line.example.com (failed before) |

## Local Verification

- The new test failed before the fix; the file's 9 tests pass after. The existing test (bare value) is unchanged.

## Deviations from Assessment

None.
