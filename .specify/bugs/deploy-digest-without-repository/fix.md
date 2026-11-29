# Bug Fix: deploying a bare digest from the web shows "Something went wrong"

- **Slug**: deploy-digest-without-repository
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

A reference with no repository is refused on the image field with the form to type; the e2e types repository@digest.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/web/src/features/services/deploy-view.tsx` | modified | empty repository refused on the field |
| `apps/web/test/service-overview.test.tsx` | added test | failed before the fix |
| `apps/web/test/e2e/deploy.spec.ts` | updated input | `registry.local/web@sha256:…` (spec 003 expectation change; the assertions are unchanged) |

## Local Verification

- Unit test fails before, passes after; Playwright deploy spec run recorded in the commit.

## Deviations from Assessment

None.

## Follow-ups

- None.
