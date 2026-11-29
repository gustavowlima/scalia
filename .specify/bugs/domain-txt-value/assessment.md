# Bug Assessment: domain add prints the whole record line as the TXT value

- **Slug**: domain-txt-value
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, custom domain)
- **Verdict**: valid
- **Severity**: low

## Report (verbatim or summarized)

`scalia domain add` printed `value: _scalia-verify.app.scalia-e2e.test TXT scalia-verify=<token>`. A TXT record created with
that value never verifies; the value is only `scalia-verify=<token>`.

## Symptom

The panel's `expectedTxt` is the whole record line (apps/api/src/rpc/domain-procedures.ts). The CLI (rpc-client.ts
addDomain) prints it as the value. The CLI test's fake answered a bare value, so the test passed against a format the panel
never sends.

## Suspected Code Paths

- `apps/cli/src/rpc-client.ts` addDomain.

## Proposed Remediation

**Preferred**: the value is the text after " TXT " (the whole string when the separator is absent). The contract field stays
as it is: the web shows it as the record line.

**Tests to add**: the fake answers the real format for one host; the CLI shows only the value.
