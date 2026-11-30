# Bug Fix: `scalia vm list` hides the name the other vm commands take

- **Slug**: vm-list-hides-name
- **Fixed**: 2026-11-30
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/cli/src/client.ts` | modified | `Vm.name` |
| `apps/cli/src/rpc-client.ts` | modified | `toVm` keeps `name` |
| `apps/cli/src/commands/vm.ts` | modified | `vmLine` prints the name first |
| `apps/cli/test/vm-commands.test.ts` | added test | names `a`, `b`, `c` from the fixture |

## Local Verification
- Before: the test received `undefined` names. After: apps/cli 96 pass, typecheck and biome clean; on the HA panel
  `vm list` printed `vm-77c88d9b …` and `vm cordon vm-b3d4a28b` worked.
