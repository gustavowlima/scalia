# vms
keywords: vm, edge, worker, builder, control, registration, presence, drain, pool
status: active
updated: 2026-11-27

## current

- VM roles: `worker`, `edge`, `control`, `builder` (`VM_ROLES` in `apps/api/src/vms/registration.ts`; ADR-025).
- Registration tokens: `createRegistrationToken` and `consumeRegistrationToken`. Only the SHA-256 hash is kept; the comparison uses `timingSafeEqual`.
- Presence (`classifyPresence` in `apps/api/src/vms/presence.ts`): a VM is reachable while its last contact is within 60 s, unreachable after that, unknown if it never made contact.
- A VM applies a panel version only when the panel's version is newer (`presence.ts`, RNF-32).
- VM state: `deriveVmState` and `classifyVmOsDigest` (`apps/api/src/vms/state.ts`). The OS digest is `match`, `drift` or `unknown`. `isolatesFromScheduling` says which states keep a VM out of placement.
- Drain (`planDrain` in `apps/api/src/vms/drain.ts`): make-before-break; the running count stays at or above `minAvailable`; targets are picked round-robin, since there is no capacity input yet.
- Pools (ADR-031) are not implemented. There is no pool code in the repo.

## avoid

- Do not drain below `minAvailable`.
- Do not read round-robin placement as balanced; there is no capacity data yet (`drain.ts` comment).
- Do not assume a pool layer exists when placing VMs or replicas.
