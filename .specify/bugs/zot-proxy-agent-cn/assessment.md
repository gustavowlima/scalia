# Bug Assessment: the Zot proxy refuses every agent pull

- **Slug**: zot-proxy-agent-cn
- **Created**: 2026-11-29
- **Source**: audit of task T026
- **Verdict**: valid
- **Severity**: high

## Symptom

`images/bootc/control/config/zot/zot-proxy.Caddyfile` maps the client subject `CN=agent-<vm id>` to the Zot user `agent-pull`; the panel's CA issues agent certificates as `CN=vm-<vm id>` (`apps/api/src/pki/ca.ts`, `issueAgentCert`). No agent subject matches, so every agent pull falls to the default 403.

## Root Cause

Confidence: high. The proxy map and the CA's subject were written apart and nothing checks them together.

## Proposed Remediation

Match `^CN=vm-[a-z0-9-]+$` in the proxy, and add a test that issues an agent certificate with the real CA and checks the proxy pattern against its subject.
