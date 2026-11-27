---
description: One-time AI workflow setup for this repo. Run only when the developer explicitly asks for project setup, onboarding or changing the design source; never start it on your own.
---

Run the steps in order; skip a step that does not apply and say so in one line. Ask before installing anything. Paths are relative to the repo root.
Your tool is one of `claude-code`, `codex`, `antigravity`, `cursor`; if unsure, ask.

## 1. Requirements

- Claude Code only: run `beyond ai sync-skills`; if it linked or copied anything, ask the developer to restart the session.
- Run `beyond ai doctor --tool <your-tool>`.
- For each MISSING item, show its fix and ask the developer to configure it. Never install plugins or approve hooks on their behalf. If they ask you to run an install command, run only that one, then rerun doctor.
- An MCP reported missing but available among your tools counts as present. A missing design source is expected here; step 4 resolves it.

## 2. AGENTS.md

- If the `beyond-ai` block is missing, ask the developer to run `beyond ai init`. If `beyond` is not installed, append `templates/agents-blocks.md` to AGENTS.md (create it if absent) and show the diff.
- Ensure CLAUDE.md contains the line `@AGENTS.md`; add it, never rewrite the rest of the file.
- Read AGENTS.md outside the managed blocks. List each rule that contradicts the `beyond-ai` block (another task or spec flow, a different review process, hardcoded visual values) and ask keep or remove for each. Never delete without an explicit yes.

## 3. Stack

- Infer the stack from the manifests and config present (package.json, pyproject.toml, go.mod, Cargo.toml, pom.xml, build.gradle, composer.json, Gemfile, *.csproj...): language, framework, data stores, test runners, and whether the project has a UI.
- No manifest (a new project): ask the developer for the intended stack and mark it `planned`. Recommend creating the project skeleton with the stack's generator before the first feature.
- Monorepo (several packages or apps): record the stack per package. Package-specific agent rules can live in a nested AGENTS.md in that package; the root keeps the managed block.
- Confirm the result with the developer. It feeds step 7.

## 4. Design source

No UI: set Tool to `none` in step 6 and skip to step 7.

Otherwise collect evidence before asking: `git ls-files '*.pen'`, figma.com URLs in README, docs/ and specs/, and design MCP servers available in this session.
Show it and ask the developer to confirm:
- Tool: `figma`, `pencil`, `openpencil` or `none` (code is the source). Any other tool must first be added to `designSources` in `ai-kit/extensions/beyond/requirements.json` of the Beyond-cli repo (never edit the installed copy).
- Location: Figma file URL or `.pen` path.
- Access: who owns it and how to request access.

Verify access:
- Figma: call `get_metadata` on the file URL. On failure, check the MCP is connected and authenticated, then retry.
- Pencil: the app must be open for its MCP server to run. Open the `.pen` file and read its variables.
- OpenPencil: the app must be open with the `.fig` loaded (`list_documents`). Call MCP tools one at a time; parallel exports hang the app. Variables may lag behind the design-system frames: read the frame fills and prefer them when they disagree.
- If access still fails, say what is missing, skip step 5 and continue; the developer can rerun setup once access works.

## 5. DESIGN.md and Impeccable (Tool is `figma`, `pencil` or `openpencil`)

- Read the variables from the source (Figma `get_variable_defs`, Pencil variables tool, OpenPencil `design_to_tokens` plus the design-system frame fills).
- No DESIGN.md: create it from those variables in the DESIGN.md format.
- DESIGN.md exists: write the source version to `DESIGN.from-source.md`, run `npx @google/design.md diff DESIGN.md DESIGN.from-source.md`, show the result and let the developer decide. Never overwrite silently. Delete the temp file afterwards.
- Run `npx @google/design.md lint DESIGN.md` and fix errors.
- Run impeccable `init`, telling it the design source is authoritative and DESIGN.md already exists. It writes PRODUCT.md. Then impeccable `hooks on`, and remind the developer to approve the hooks in their tool.
- Never run impeccable `document`.

## 6. Design source block

Edit only the lines between `design-source:start` and `design-source:end` (Tool, Location, Access; `none` / `-` / `-` without a design source). Show the diff.

## 7. Constitution

If `.specify/memory/constitution.md` has no `## Stack` section, run `speckit.constitution` with `templates/constitution-principles.md` and the stack confirmed in step 3.

## 8. Acceptance test setup

Make sure the project can run acceptance tests at its interfaces (endpoints: an HTTP integration test setup; CLI: process-level tests). If none exists, propose the minimal setup for the stack and wait for approval.

Projects with a UI (propose each missing item and wait for approval):
- Playwright: `npm init playwright@latest` (or the pnpm/yarn equivalent) if `@playwright/test` is missing, plus `@axe-core/playwright` for accessibility checks.
- `playwright.config`: a `webServer` entry that starts the app with the project's dev command and URL (`reuseExistingServer: !process.env.CI`).
- Seed test: if `seed.spec.*` is missing in the config's `testDir`, copy `templates/seed.spec.ts` there, ask how tests log in and which fixtures they need, fill it in.
- Claude Code: `npx playwright init-agents --loop=claude` for the planner and generator agents. Then delete `.claude/agents/playwright-test-healer.md` (it changes expected results and adds fixme), delete the `specs/README.md` it creates (Spec Kit owns `specs/`), and keep a single seed test in `testDir`.
- Visual baselines (`toHaveScreenshot`) are stored per platform, because fonts render differently on each OS. If the team mixes macOS, Windows and Linux, run visual tests in one environment (the official Playwright Docker image, or CI) and say so in the constitution's Stack section.
- Run the seed test once; it must pass.

## 9. Finish

- Rerun doctor. Every required item is OK, or the developer accepted the gaps.
- Suggest committing on `chore/ai-setup` and opening a PR.
- Summarize: tool, stack, design source, what was installed, what is still missing.
