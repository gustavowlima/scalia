# Bug Fix: `scalia service create --command` cannot pass an argument that holds a space

- **Slug**: cli-command-quoting
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`commandWords` (`apps/cli/src/commands/validate.ts`) splits `--command` as a shell does, with no expansion; an unclosed quote is
refused. `service create` uses it.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/cli/src/commands/validate.ts` | modified | `commandWords` |
| `apps/cli/src/commands/deploy.ts` | modified | `service create` uses it; flag help updated |
| `apps/cli/test/command-words.test.ts` | added test | plain, quoted, escaped, unclosed |

## Local Verification

- The test failed before the fix (no export), passes after; the CLI suite passes.
