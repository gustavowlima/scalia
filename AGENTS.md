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

<!-- design-source:start (managed by speckit.beyond.setup, do not edit by hand) -->
- Tool: UNSET
- Location: UNSET
- Access: UNSET
<!-- design-source:end -->
