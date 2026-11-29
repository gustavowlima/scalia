# Bug Assessment: the panel link keeps the certificate it read at start

- **Slug**: link-stale-identity
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack, validating spec vm-reenroll)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

After a re-enrollment on w2, agent-net wrote the new identity ("registered as 098fd351-…"), but the panel link kept failing
every few seconds. It came up only after `systemctl restart scalia-agent-net`.

## Symptom

The link loop (apps/agent/src/main.ts) reads identity.json once and hands the certificate to `runSync`, which reconnects
forever with it. The log push and the metrics push do the same. A re-enrollment never reaches them, and neither does a
renewal (renew-loop.ts rewrites the file "for the next connection", but the next connection reuses the certificate in
memory): once the first certificate expires, any reconnect fails until the agent restarts. Expected: every connection
presents the certificate in identity.json.

## Suspected Code Paths

- `apps/agent/src/main.ts` link, logPush, metricsPush — `yield* certificate` once per supervised run.

## Root Cause Hypothesis

The certificate was treated as constant for the process's life. Confidence: high (reproduced; a restart fixed it).

## Proposed Remediation

**Preferred**: a helper runs each connection loop with the current identity, raced against a watch of identity.json
(`identityChanged`); when the file changes, the loop ends and the next round reads the new certificate.

**Alternatives**: pass `runSync` an effect that reads the certificate per session. That changes the sync API and its tests,
and the two pushes need the same change.

**Tests to add**: `identityChanged` ends when the file's contents change, and not before.

## Risks & Considerations

- A renewal ends a healthy session once (every ~12 h); the link reconnects at once.
