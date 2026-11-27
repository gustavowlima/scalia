---
description: Write one acceptance test per requirement at the interface the feature exposes; test-first where the interface allows it
---

Active feature: `.specify/feature.json` → `<dir>`; `<ID>` is the tracker id at the start of the folder name (e.g. `PROJ-7`), or the whole folder name when there is none.
This command runs twice: before implementation (hook `before_implement`) and after it (hook `after_implement`).

Test each FR-xxx and testable SC-xxx where its user meets it, with the project's existing test runner:
- HTTP or RPC endpoint: integration test calling the real handler (routing, validation, auth), asserting status, body and the contract, including the unauthorized case;
- CLI command: run the process, assert exit code and output;
- library or internal module: test through its public API only;
- screen or user flow: Playwright e2e starting from the seed test (`seed.spec.*` in the Playwright test dir: auth and fixtures), with an accessibility check (`@axe-core/playwright`, no serious or critical violations). The app is started by the config's `webServer`.
Never write UI e2e tests for an isolated component.

## Plan

If `<dir>/test-plan.md` does not exist, write it: one scenario per requirement, happy path plus the main error case, each with steps and expected result. Follow the requirement → test table the developer approved in `confirm`; do not explore beyond the spec.
Stop for the developer's review only if the plan adds, drops or changes a requirement, interface or timing compared to that table. Otherwise continue.
If the Playwright test agents are installed (`.claude/agents/playwright-test-planner.md`, `playwright-test-generator.md`), the planner may draft UI scenarios and the generator may write them, with exactly this scope and output paths (their default `specs/` root collides with Spec Kit). Never use the healer.

## Before implementation

Write the tests for endpoints, commands, libraries and logic. Run them: each must fail because the behavior is missing (not because of a broken test). Screens wait for the UI.

## After implementation

Write the screen tests. Run all of this feature's tests (by tag, file or name filter, not the whole suite); all must pass.

## Every test

- Put `@<ID>` and the requirement id on one line of the test: its title, or a comment on the line above it (e.g. `"filters by date @PROJ-12 @FR-003"`).
- Playwright: prefer role/label locators; no `waitForTimeout`, no `networkidle`.

## Failing tests

Do not use the Playwright healer. Fix it yourself:
- broken locator, wait, fixture or setup: fix the test;
- wrong behavior: fix the code;
- the expectation itself is wrong: the spec is wrong. Ask the developer, update `spec.md`, then the test.
Never change an expected result on your own, and never skip or disable a test.
