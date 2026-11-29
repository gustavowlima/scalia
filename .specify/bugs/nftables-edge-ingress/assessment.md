# Bug Assessment: VM ingress accepts any WireGuard peer for replica ports

- **Slug**: nftables-edge-ingress
- **Created**: 2026-11-29
- **Source**: pasted text (developer report, with reproduction on the test VM)
- **Verdict**: valid
- **Severity**: critical

## Report (summarized)

The receiving VM's nftables ingress rule opened each replica's declared port to every WireGuard peer, not only to edge VMs. `renderNftables` emitted `iifname "wg0" ip daddr @<pair> tcp dport <ports> accept` with no source restriction. Any VM in the mesh, including a VM running another project's replicas, could reach a replica of this VM on its declared ports. The developer reproduced this on the test VM with two network namespaces: replica A (VM A) reached replica B:8080 (VM B) with the result `OPEN`.

Source of the report: developer message in this session. No URL was supplied, so no URL fetch took place.

## Symptom

Expected: a replica accepts TCP traffic on its declared ports only from edge VMs, and replicas of other projects are unreachable. Observed: a replica on one VM accepts traffic on its declared port from a replica of another project on another VM over WireGuard.

## Reproduction

1. Build two network namespaces (VM A, VM B) joined by WireGuard, each with a bridge and one replica per project (script: `mesh-bypass.sh`, run as root on the test VM).
2. Load the ruleset for each VM from `renderNftables` (pre-fix output: ingress rule with no `ip saddr` match).
3. Remove the ruleset on VM A, which simulates a compromised source VM.
4. From replica A, connect to replica B on port 8080.
5. Pre-fix result: `OPEN`. Expected: `BLOCKED`.

## Suspected Code Paths

- `apps/api/src/network/policy.ts:53-66` — ingress rule. Pre-fix it matched only `iifname "wg0" ip daddr @<pair>`, with no source test.
- `apps/api/src/network/policy.ts:32-39` — `renderNftables(pairs, edges)`. Pre-fix it did not take an edge list; the new validation of declared ports runs here.
- `apps/api/test/network-policy.test.ts` — assertion "edges reach the declared ports, and no others" encoded the pre-fix rule.

## Root Cause Hypothesis

Confidence: high. The rule was written as "declared port open on the WireGuard interface" and the peer was never restricted. WireGuard's `allowed-ips` and the `wg0` antispoof rule only limit which source addresses may enter the interface (`10.96.0.0/12`, `10.200.0.0/16`). They do not limit which mesh peer may reach a pair. The edge set was missing from the ruleset, so the ingress rule had nothing to match.

## Status of the Fix

Applied before this assessment was written, which breaks the AGENTS.md order (bug assessment and approved failing test before the edit). Recorded here for review:

- `renderNftables(pairs, edges)` emits the ingress rule only with `ip saddr @edges`, and emits the `edges` set only when edges are listed. With no edge, no port opens to the mesh.
- Declared ports are validated on every call, even with no edges.
- Test "edges reach the declared ports, and no others" now asserts the edge-only rule. The developer approved this expectation change.
- Two new tests cover the edge-only rule and the no-edge case.
- Post-fix mesh-bypass result: replica A → replica B:8080 `BLOCKED`. Full API suite: 547 pass, 0 fail.

No test failed before the edit, so the evidence of the bug is the namespace reproduction above, not a unit test.

## Proposed Remediation

**Preferred**: keep the applied change. It restricts the ingress rule to the edge set and validates the port list unconditionally. Next step is to wire the generator into production: the panel builds one ruleset per VM, with the WireGuard addresses of that VM's edge peers, and sends it through `nftables.apply` (`packages/contracts/src/agent-operations.ts:86`, `apps/agent/src/exec/agent-exec.ts:116`). Until that wiring exists, production VMs run without this rule.

**Alternatives**:
- Restrict by source in the WireGuard `allowed-ips` per peer. Rejected: it does not separate edges from replicas, and it duplicates the policy outside the ruleset.

**Files likely to change** (already changed for the rule itself):
- `apps/api/src/network/policy.ts`
- `apps/api/test/network-policy.test.ts`
- For the production wiring (not yet done): panel code that calls `renderNftables` and sends `nftables.apply`, plus a test for the edge list per VM.

**Tests to add or update**:
- Ingress rule matches only edge addresses, and declared ports only (done).
- No edge listed → no `tcp dport` rule and no `edges` set (done).
- Invalid port refused even with no edge (done).
- Panel-side: each VM's ruleset carries exactly its edge peers (not done).

## Risks & Considerations

- Security: until the production wiring lands, replicas of different projects can still reach each other from any VM in the mesh. This is the main exposure.
- Process: the fix was applied before the assessment and before a failing test. Future bugs follow the AGENTS.md order.
- Migration: none. The ruleset is rendered at apply time, not stored.
- Operations: a VM whose edge list is empty will accept no inbound traffic on replica ports. Confirm the edge list is populated before the wiring goes live.
- The renderer emits `delete table inet scalia` without `add table`. The agent (`apps/agent/src/exec/nftables.ts`) prepends `add table`, so production apply works; any new caller must do the same.

## Open Questions

- [NEEDS CLARIFICATION: whether the production wiring is a bug fix or a feature. AGENTS.md treats new behavior as a feature that needs an approved spec; the developer has not yet answered this.]
