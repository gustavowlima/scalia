---
description: Verify behavior, interfaces and (for UI) design fidelity and accessibility of the implemented feature
---

Run the steps in order; skip a step that does not apply and say so in one line. Fix a failure before moving on. Report only failures and the verdict.

1. **Checks**: `beyond ai check tests tokens coverage`. Silent means pass.
2. **Behavior**: the feature's acceptance tests and the unit tests of the changed modules.
3. **Interfaces**, for each one the feature adds or changes:
   - contract in `<dir>/contracts/`: the implementation matches it (routes or commands, inputs, outputs, error codes);
   - endpoint: input validated at the boundary, authorization checked (not only authentication), no stack trace, internal error or personal data leaked to the client or logs, failures logged with a correlation id;
   - breaking change: it is called out in the spec and versioned or deprecated.
4. **Screens**: run `speckit.beyond.ui-check` (visual baselines, design frame, accessibility, UI quality). It skips itself when no UI changed. Its design suggestions do not affect the verdict; failing visual or accessibility tests do.

Verdict, one line:
- `verified`: every applicable step passed;
- `partial`: a step could not run (name it and why);
- `failed`: a step failed and is not fixed.

Report the feature as done only when `verified`, or when the developer explicitly accepts a `partial`; then append `<YYYY-MM-DD> | verify partial | <ID> | <step> | <reason>` to `.specify/memory/overrides.md`.
