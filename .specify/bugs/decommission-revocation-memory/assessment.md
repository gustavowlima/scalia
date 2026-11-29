# Bug Assessment: a decommissioned VM can reconnect after a panel restart

- **Slug**: decommission-revocation-memory
- **Created**: 2026-11-29
- **Source**: pasted text (T074 pending item: "revogação guardada só em memória")
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

vm.decommission revokes the VM's certificate through the hub (`apps/api/src/agent/hub.ts` revoke), which keeps the revoked ids in a
Ref. A panel restart empties it. The agent certificate stays valid for up to 24 hours, and `/agent/sync` checks only the subject.

## Symptom

After a restart, a decommissioned VM opens /agent/sync again and receives events. Renewal is already refused (issuer.ts checks the
persisted decommissioned state). Expected: the link is refused too.

## Reproduction

1. Record a VM as decommissioned; start a panel with a fresh hub.
2. GET /agent/sync with `X-Client-Cert-Subject: CN=vm-<id>`: the route goes on to the WebSocket upgrade.

## Suspected Code Paths

- `apps/api/src/agent/route.ts` agentSyncRoute: no check of the VM's persisted state.

## Root Cause Hypothesis

The revocation the link honours is only the hub's in-memory set. Confidence: high.

## Proposed Remediation

**Preferred**: the route refuses with 403, before any upgrade, a VM whose persisted state is decommissioned. The hub's revoke stays: it
ends a stream that is open when the VM is decommissioned.

**Files likely to change**: `apps/api/src/agent/route.ts`, `apps/api/test/agent-sync.test.ts`.

**Tests to add or update**: /agent/sync from a decommissioned VM, with a fresh hub, gets 403.

## Risks & Considerations

- One store read per connection; connections are long-lived, so the cost is negligible.

## Open Questions

- None.
