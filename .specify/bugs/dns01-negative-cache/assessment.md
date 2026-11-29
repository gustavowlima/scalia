# Bug Assessment: the DNS-01 check reads a freshly made record through a cache that says it does not exist

- **Slug**: dns01-negative-cache
- **Created**: 2026-11-29
- **Source**: pasted text (live Cloudflare test, zone zorel.dev)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

`tests/integration/cloudflare-dns.test.ts` against the real Cloudflare API: the TXT record was created, but polling public DNS
for 60 s never saw it. The same record, read 5 s after it was made, was visible at the authoritative nameserver and through
Cloudflare's resolver.

## Symptom

The first lookup ran right after the record was made, before every Cloudflare nameserver had it; the recursive resolver cached
"no such name" for the zone's negative TTL, and every later lookup in the window got that answer. The panel's DNS-01 check
(`awaitTxt` in domains/auto.ts, through `dnsTxtResolver`) looks the same way, right after `setTxt`, through the system's
recursive resolver: with a real zone the wildcard round would fail every time. Expected: the check sees the record as soon as
the provider publishes it.

## Suspected Code Paths

- `apps/api/src/domains/txt-dns.ts` — the only resolver is the system's recursive one.
- `apps/api/src/index.ts` — the wildcard round uses it.

## Proposed Remediation

**Preferred**: a resolver that finds the zone's nameservers (NS of the record's parents, nearest first) and reads the TXT record
from them; with no nameservers found (a private test zone), the system resolver. The wildcard round uses it.

**Tests**: the live test reads through that resolver from the first look right after the record is made.
