# AGENTS.md

<!-- beyond-ai:start (managed by beyond ai, do not edit) -->
## Workflow

Classify every code-change request by risk before acting. Questions and explanations need no classification.
Invoke commands as `/name` in Claude Code, `$name` in Codex, by name elsewhere. Spec Kit ids use dots (`speckit.bug.assess`); in skills mode they are hyphenated (`speckit-bug-assess`).

- **Small change**: no new behavior and no change to an interface, persisted data, security or dependencies (copy, style, config value, typo). State a 3-line plan, wait for ok, implement.
- **Refactor / chore** (restructure, rename, dependency or tooling upgrade) with no behavior change: state the plan, wait for ok; existing tests must pass before and after without editing their assertions. Behavior change found on the way → stop and treat it as a bug or feature.
- **Bug**: run `speckit.bug.assess`. Do not edit code before the cause and a failing test are approved.
- **Feature** (new behavior, screen, endpoint, command, data or business rule): run `speckit.specify`; for a tracker task pass `SPECIFY_FEATURE_DIRECTORY=specs/<TRACKER-ID>-<slug>`. Do not plan before the spec is approved.
- Unsure: ask one line, "Small change, refactor, bug or feature?".

Commits: every commit message is written in English (subject and body), in every commit, without exception.

If Tool below is UNSET, suggest `speckit.beyond.setup` once and continue. If a required skill or MCP server is missing, suggest `beyond ai doctor`.
Claude Code: if `speckit-*` skills are missing after a pull, run `beyond ai sync-skills` and restart the session.

## Quality

Before saying done, `beyond ai check` must report no failures (its `warning:` lines are design suggestions and never block). A failure is fixed, or the developer explicitly approves it: then append `<YYYY-MM-DD> | <check> | <file> | <text after → in the report> | <reason>` to `.specify/memory/overrides.md`, which silences exactly that failure.
Never make a failing test pass by changing its expected result, or by skipping or disabling it.
Imports inside a package use the `@/` alias (`from "@/states"`), never `../`; between packages use `@scalia/...`. Imports have no file extension. Do not enable `allowImportingTsExtensions` or other options to silence an editor or typecheck error; fix the import.
With a design source: prefer visual values from DESIGN.md and follow the design source on visuals; design gaps are suggestions, never blockers. Screens that exist there are never restyled with impeccable (`bolder`, `quieter`, `colorize`, `overdrive`, `delight`, `document`).

## Review

Manual only, before a PR: `ponytail-review` on the diff (any lane). `ponytail-audit` on the whole repo when the developer asks or when triaging `docs/debt.md`.
Run `security-audit` only when the developer asks. Never commit its reports.
Out-of-scope findings go to `docs/debt.md`, never into the current change.
<!-- beyond-ai:end -->

## Vendored repositories

- `repos/effect` is a read-only copy of the Effect repository at tag `effect@4.1.7`, the version this repo uses. It is ignored by git (`.gitignore`) and by Biome. Recreate it with `git clone --depth 1 --branch effect@4.1.7 https://github.com/Effect-TS/effect.git repos/effect`. It is a plain clone, not a `git subtree`, so it adds no commits and no history to this repo.
- Before writing Effect code, read `node_modules/effect/AGENTS.md` completely (the guide shipped with the installed Effect package, so it matches the version we use) and follow the links it names. For Effect source, use `repos/effect` at the same version, and prefer its examples over generated guesses or web search results.
- Use the `Predicate` module for runtime checks (`Predicate.isObject`, `Predicate.isString`, ...). Do not write hand-made guards such as `isRecord`.
- Write reusable Effect functions with `Effect.fn("name")` (traced) or `Effect.fnUntraced` (library code, hot paths). Do not write a function whose only job is to return an `Effect.gen`.
- Do not edit files under `repos/`, and do not import from `repos/` in application code.

## Effect

Server code (`apps/api`, `apps/agent`) uses Effect 4 for every side effect:
- processes through `ChildProcessSpawner` (`effect/process`), with argv arrays, never a shell string;
- files through `FileSystem` (`effect/FileSystem`), and paths through `Path` (`effect/Path`);
- long-lived dependencies as services: `Context.Service` with a `make` effect and a `layer`, provided by a Layer. Tests provide a fake layer (`FileSystem.layerNoop`, `Layer.succeed`), not a patched global.
- Bun-native APIs (`Bun.file`, `Bun.spawn`, `Bun.write`) are used only where the platform layer is built (`BunServices`), not in operation code.

Promise is allowed only at a boundary the code does not yet own (for example a port the rest of the codebase awaits). The Effect runs inside it with `Effect.runPromise`, and the boundary says so in a comment.

Pure logic and Schema validation stay plain functions. Do not wrap them in Effect for its own sake.

Before writing Effect code, check the current v4 documentation (`/websites/effect_website_v4`, Context7). Do not write Effect 3 APIs (`catchAll`, `Effect.either`, `Context.Tag`) in this repo.

## Code quality

Learned from the thermo-nuclear review of the agent and restore work. They apply to every change, and to a PR's review.

- **File size.** A file must stay under 1000 lines. A change that pushes a file past 1000 splits the file first, along its concepts, before adding code to it. An existing oversized file is debt (`docs/debt.md`) and is not grown.
- **Rules live in the model.** An allowed transition belongs in the state machine (`packages/domain/src/states.ts`), not as an `if` exception in the caller. A new exception to a flow means a new transition, or a new state, in the machine.
- **One wire contract.** A request or response shape that crosses an app boundary is defined once in `packages/contracts`, and both sides import it. Apps do not copy types from each other; a copy is a drift waiting to happen.
- **Effect at the boundary, once.** Promise-facing ports are one generic boundary (`onHost`, one per module), not a wrapper per call. The Effect program is the unit of logic; the Promise is only where a port requires it.
- **No thin wrappers.** A helper earns its place by hiding a decision: a policy, a mapping, an error shape. A function that only forwards to another is removed and its caller calls the real thing.
- **Timing is a value.** Retries, delays and limits are `Schedule` values, passed in or defaulted in one place. A numeric option that only a test sets is replaced by the schedule itself.
- **Independent work runs together.** Effects with no ordering between them run with `Effect.all` and a concurrency setting. Related state changes are one write, or one transaction, so a half-applied state cannot be left behind.
- **Types at the edge.** Casts, `unknown`, `any` and optional fields need a comment that names the invariant they rely on. Prefer decoding with a Schema at the boundary over a cast inside the flow.
- **Reuse canonical helpers.** Search for an existing helper before writing one (`fail`/`message` in `apps/agent/src/reconcile/types.ts`, `Result`, the contracts' error types). One fake per service lives in `test/support/`; tests do not rebuild a fake that exists.
- **Review before PR.** `ponytail-review` on the diff, and `thermo-nuclear-code-quality-review` (run by the developer) on the branch.

<!-- design-source:start (managed by speckit.beyond.setup, do not edit by hand) -->
- Tool: UNSET
- Location: UNSET
- Access: UNSET
<!-- design-source:end -->
