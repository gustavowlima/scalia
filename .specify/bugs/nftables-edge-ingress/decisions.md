# Decisions: nftables-edge-ingress

- **2026-11-28**: developer approved the expectation change in `apps/api/test/network-policy.test.ts` ("edges reach the declared ports, and no others") from the pre-fix rule to the edge-only rule. Classified as a security bug, not a feature.
- **2026-11-29**: developer approved the fix via `/speckit-bug-fix`.
- **Open**: whether wiring `renderNftables` into the panel's `nftables.apply` (one ruleset per VM, with its edge addresses) is a bug fix or a feature. Not decided; a feature needs an approved spec under AGENTS.md.
