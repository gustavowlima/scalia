# Bug Fix: vm.uncordon clears drift and unreachable

- **Slug**: uncordon-clears-drift
- **Fixed**: 2026-11-29
- **Status**: applied

| File | Change |
|---|---|
| `apps/api/src/rpc/handlers.ts` | `vm.uncordon` refuses any state but `cordoned` |
| `apps/api/test/rpc-domain-vm-procedures.test.ts` | added the regression test (failed before, passes after) |
