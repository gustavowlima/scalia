# Bug Assessment: a new VM cannot register with a panel whose certificate comes from a private CA

- **Slug**: registration-panel-ca
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

Agents with `SCALIA_PANEL_CA_FILE=/etc/scalia/panel-trust.pem` logged `registration refused: ... Transport error (POST
https://panel.scalia.e2e:8443/agent/register)` forever, while `curl --cacert /etc/scalia/panel-trust.pem` from the same VM reached
the panel.

## Symptom

agent-net's registration used the default HTTP client, which trusts only the system store; only the mTLS link read
SCALIA_PANEL_CA_FILE. With the documented setup (a panel certificate from a private CA, docs/operations/panel-proxy.md), no new
VM could register. Expected: the registration trusts the same CA as the link.

## Reproduction

1. Panel behind a TLS terminator with a private-CA certificate; agent.env names that CA in SCALIA_PANEL_CA_FILE.
2. Start a new agent with a registration token: the registration fails with a transport error.

## Suspected Code Paths

- `apps/agent/src/main.ts` register: registerVm runs on the ambient HttpClient (BunHttpClient), with no CA.

## Root Cause Hypothesis

The panel CA was wired into the link's client only. Confidence: high (reproduced; fixed by giving the registration the CA).

## Proposed Remediation

**Preferred**: a `panelTrustHttpClient(ca)` (fetch with `tls: { ca }`, the system store when no CA is set), provided to the
registration with the CA the link already reads.

**Files likely to change**: `apps/agent/src/net/boot-report.ts`, `apps/agent/src/main.ts`, `apps/agent/test/boot-report-send.test.ts`.

**Tests to add or update**: the panel trust client hands the CA to fetch.

## Risks & Considerations

- None: with no CA set the system store is used, as before.

## Open Questions

- None.
