---
description: Show a short scope summary after tasks and wait for the developer's approval
---

Read `spec.md`, `plan.md` and `tasks.md` of the active feature (`.specify/feature.json`). Do not re-read the codebase.

Design items are suggestions, never blockers: say them in one line each and continue.
If the feature adds or changes a screen and the AGENTS.md design source Tool is `figma`, `pencil` or `openpencil`:
- no `PRODUCT.md`: suggest `impeccable init`;
- no `DESIGN.md`: suggest `speckit.beyond.setup` (DESIGN.md comes from the design source, never from `impeccable document`);
- a screen without a frame in the spec: look for it in the design file through the design MCP (a frame named like the screen). Found: propose the link and fill it in after the developer confirms. Not found: ask once, "Is there a frame for <screen>? Paste the link or say none". None: suggest `impeccable shape` for that screen. Whatever the answer, continue.

Print at most 12 lines:

1. **In scope / out of scope** (one line each).
2. **Requirement → test**: each FR-xxx and testable SC-xxx, the interface its test runs at, and when it is written: before implementation (endpoint, command, library, logic) or after (screens, which need the UI). This table is what `acceptance` will follow.
3. **Interfaces**: each screen, endpoint, command, event or public API the feature adds or changes, with its design frame or contract (a screen may have no frame).
4. **New modules and dependencies**: for each, why nothing existing could be reused.
5. **Risks**: data or personal data changes, breaking interface changes, security-sensitive paths (one line, or "none").

Then ask: "Approve and implement?" and wait. Do not write code before an explicit yes.
If the developer cuts scope, append the cut items to `docs/debt.md` and update `tasks.md` and the table above.
