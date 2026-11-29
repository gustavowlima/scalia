# Bug Fix: the DNS-01 check reads a freshly made record through a cache that says it does not exist

- **Slug**: dns01-negative-cache
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/domains/txt-dns.ts` | modified | `authoritativeTxtResolver`; `txtLookup` takes the resolve function |
| `apps/api/src/index.ts` | modified | the wildcard round checks propagation through it |
| `tests/integration/cloudflare-dns.test.ts` | modified | reads through the product resolver, from the first look |

## Local Verification

- Live Cloudflare (zone zorel.dev): the polling of public DNS failed for 60 s before; through the authoritative resolver the
  record is seen at once, and removed after. 1 pass.
- OrbStack (private zone, no NS published): the resolver falls back to the system's, and the wildcard is issued again.

## Deviations from Assessment

None.
