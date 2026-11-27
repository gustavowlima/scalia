---
description: Spec gate and lean planning rules for the plan about to be written (runs before speckit.plan)
---

1. **Spec gate**: run `beyond ai check spec`. It must be silent: fix content issues with the developer (or by clarify), and the spec must be approved (`**Status**: Approved`, set only after someone on the team explicitly approves it). If it is not silent, stop: do not plan.

2. For the plan you are about to write, these rules take precedence over the core plan phases wherever they conflict:

- **Stack**: it is fixed in the constitution's Stack section. Fill Technical Context from it; do not research it.
- **Phase 0**: no research agents and no research.md. Each real unknown about a library or API becomes one entry in a Decisions section of plan.md, using a documentation tool (e.g. Context7) at most once per unknown. If the spec does not answer something that blocks the plan, stop and ask (max 3 questions).
- **Phase 1**, only what the feature needs:
  - data-model.md only if the feature adds or changes persisted data (entities, fields, reversible migrations; personal data: where stored and for how long);
  - contracts/ only if the feature adds or changes an external interface (endpoint, command, event, public library API), as a single file in the format the project uses (e.g. OpenAPI for HTTP);
  - never quickstart.md: acceptance tests per requirement replace it (`test-plan.md`).
- **Code conventions** (apply to every task that writes code, and to the plan's Structure section): imports inside a package use the `@/` alias (`from "@/states"`), declared per package in `tsconfig.json` (`paths`); between packages use `@scalia/...`; never write `../`. Imports have no file extension (`from "@/states"`, not `@/states.ts`). Never enable `allowImportingTsExtensions` or other options to silence an editor or typecheck error, fix the import. Checks to pass before a task is done: `bun run typecheck`, `bunx biome ci .` and `bun test`.
- **Codebase**: search only for names the spec mentions (modules, routes, screens, commands, tables) to find what to reuse. Read a file only to confirm its signature or API.
- **Constitution Check**: evaluate once; re-check only if the design changed after it.
- **plan.md**: delete template sections that do not apply (unused structure options, empty Complexity Tracking) and add these two tables. Never restate the spec: reference FR-xxx, SC-xxx and file paths. Length follows the feature, not a target.

```markdown
## Interfaces

| Kind | Name / route | Frame or contract | Auth (who may use it) | FRs |
|---|---|---|---|---|

## Modules

| Module | Reuse / new | Path | Notes (method used, or why nothing existing fits) |
|---|---|---|---|
```

- **Completion report**: list only the artifacts actually generated.
