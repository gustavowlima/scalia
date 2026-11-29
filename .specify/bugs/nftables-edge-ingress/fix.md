# Bug Fix: VM ingress accepts any WireGuard peer for replica ports

- **Slug**: nftables-edge-ingress
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied (production wiring added in spec `specs/vm-firewall-ruleset`, not yet deployed to a VM)

## Summary

The ingress rule opened each replica's declared port to every WireGuard peer. `renderNftables` now takes the edge VMs' WireGuard addresses and opens declared ports only to those addresses, and it refuses invalid ports even when no edge is listed. The change was applied before the assessment, so this report records what is in the tree and how it was checked.

**Update**: `renderNftables` is now called from the panel for every VM with replicas (`apps/api/src/network/vm-firewall.ts`, `apps/api/src/deploy/vm-firewall.ts`, spec `specs/vm-firewall-ruleset`). The change is in the working tree and tested; it is not yet deployed to a production VM.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/network/policy.ts` | modified | `renderNftables(pairs, edges = [])`. Ingress rule is `iifname "wg0" ip saddr @edges ip daddr @<pair> tcp dport <ports> accept` (lines 53-61). The `edges` set is emitted only when edges are listed (lines 64-66). Declared ports are validated on every call (line 39). |
| `apps/api/test/network-policy.test.ts` | modified | Expectation of "edges reach the declared ports, and no others" changed to the edge-only rule (developer-approved). |
| `apps/api/test/network-policy.test.ts` | added tests | "a declared replica port is reachable only from the edge VMs' addresses"; "with no edge VM listed, no declared port is opened to the mesh". |

## Diff Highlights

```ts
// before: any WireGuard peer reached a pair's declared ports
iifname "wg0" ip daddr @<pair> tcp dport <ports> accept

// after: only the edge VMs' addresses reach them
iifname "wg0" ip saddr @edges ip daddr @<pair> tcp dport <ports> accept
```

## Tests Added or Updated

- `apps/api/test/network-policy.test.ts` — "edges reach the declared ports, and no others": pins the edge-only rule and that no other pair's port opens.
- `apps/api/test/network-policy.test.ts` — "invalid bridge names and ports are refused before rendering": port validation runs even with no edges.
- `apps/api/test/network-policy.test.ts` — "a declared replica port is reachable only from the edge VMs' addresses".
- `apps/api/test/network-policy.test.ts` — "with no edge VM listed, no declared port is opened to the mesh".

## Local Verification

- Commands run:
  - `bun test test/network-policy.test.ts test/network.test.ts` (in `apps/api`) → 13 pass, 0 fail.
  - `bun test` (full API suite) → 547 pass, 0 fail (668 ran; the rest are skipped by the suite).
  - `bun run typecheck` → no type errors reported.
  - `bunx biome ci` on `apps/api/src/network/policy.ts` and `apps/api/test/network-policy.test.ts` → passes.
- Regression check against the pre-fix rule (scratch copy under `$CLAUDE_JOB_DIR/tmp/regress`, repo untouched; the pre-fix ingress line was restored in the copy, since `HEAD` predates the rule):
  - 3 fail, as they should: "edges reach the declared ports, and no others", "a declared replica port is reachable only from the edge VMs' addresses", "with no edge VM listed, no declared port is opened to the mesh". Each fails because the pre-fix rule `iifname "wg0" ip daddr @<pair> tcp dport …` is emitted with no source match and no edge set.
  - 7 pass in the copy, including "invalid bridge names and ports are refused before rendering". That test guards the port validation and does not reproduce the bug.
- Manual checks: mesh reproduction on the test VM (two network namespaces, `mesh-bypass.sh`), run again with the edge-only ruleset.
  - Replica A → replica B:8080 with VM A's ruleset removed: `BLOCKED` (before the fix: `OPEN`).
  - Edge → replica A:8080 declared: `OPEN`. Edge → replica A:9999 undeclared: `BLOCKED`. Cross-project replica → replica: `BLOCKED` both ways.
  - Note: the `bypass` script's row "edge → undeclared 9999" reads `OPEN` when VM A's ruleset is removed. That row's receiver is VM A, so the result is expected. The script's label is misleading and was not changed.

## Deviations from Assessment

- **Order**: the assessment's remediation comes before a failing test. The fix was applied first, and the failing test was not run before the edit. The bug evidence is the namespace reproduction, not a unit test that failed before the change.
- **Test expectation changed**: an existing expectation was updated. The developer approved this change in this session.
- **Scope**: the assessment's "Files likely to change" also listed the panel-side wiring. That is not part of this fix; see Follow-ups.

## Follow-ups

- **Production wiring (done in the tree)**: the panel builds one ruleset per VM and sends it through `nftables.apply` (spec `specs/vm-firewall-ruleset`, approved by the developer on 2026-11-29). Still open: the `wg0` of the VMs is not configured by the panel, so edges do not reach replicas over the tunnel yet (`docs/debt.md`).
- **Test-VM cleanup**: throwaway WireGuard keys remain in `/tmp/mesh` on the test VM. Remove them when the test VM is no longer needed.
- **`beyond ai check`**: fails against `BEYOND_BASE=HEAD` with 52 "assertion changed without a change to its feature's spec (needs developer approval)" items and spec 003 FR/SC tags missing. Those were not addressed by this fix; `network.test.ts` (the `renderNftables` "x; flush" assertion) is among them. `main` is not present locally, so the gate has no real base.
- **Reproduction script label**: `mesh-bypass.sh` labels the undeclared-port row as expected `BLOCKED` even when VM A's ruleset is removed. Relabel or move that row when the script is next used.
