# Beyond principles

Input for `speckit.constitution`, together with the project's confirmed stack. Keep each principle; add project-specific ones after them, and project lessons in the Lessons section.

## Stack

[Filled by setup and confirmed by the developer: language, framework, data stores, test runners, UI or not. Mark `planned` for a new project. In a monorepo, one line per package. The plan reads this section instead of researching the stack.]

## Principles

1. **Minimal code.** Reuse before writing, in this order: the codebase, the standard library, the platform, an installed dependency, new code. No speculative abstractions: no interface with a single implementation, no factory for one product, no config for a value that never changes. A new dependency is justified in the plan's Decisions (why, maintenance, license, size).
2. **Structure.** Logic lives in the layer that owns the concept. Reuse canonical helpers instead of duplicating them. No ad-hoc feature conditionals in shared code. No untyped escapes (`any`, unchecked casts) or needless optional parameters. A file that grows hard to read is split along the concepts it holds. Independent async work runs in parallel; multi-step updates are atomic.
3. **Boundaries.** Input is validated where it enters the system. Every authenticated entry point checks authorization, not only authentication. Errors are explicit and logged; internals and stack traces never reach the client. Secrets come from the environment, never from code.
4. **Personal data.** Collect only what the feature needs, never log it in clear text, and state in the spec where it is stored and for how long (LGPD).
5. **Observability.** A new endpoint, job or integration logs failures with enough context (structured, with an id to correlate) to reproduce them without a debugger.
6. **Verification.** Every functional requirement (FR-xxx) and every testable success criterion (SC-xxx) has a test tagged `@<feature-id> @<id>`, written at the interface the user meets; criteria measured only in production are marked `post-release`. A bug fix without a test that failed before and passes after is not done, unless the developer approves why it cannot be reproduced and what will detect it. An expected result changes only when the spec changes.
7. **Interfaces.** A public interface (screen, endpoint, command, event, library API) changes only through the spec. A breaking change is called out in the spec, versioned or deprecated first, never removed silently.
8. **Accessibility** (UI). Screens are usable by keyboard and screen reader: semantic elements, labels, visible focus, sufficient contrast (WCAG 2.2 AA). Acceptance tests of a screen include an automated accessibility check when the stack has one.
9. **Design fidelity** (projects with a design source). The design source is the visual brief: prefer visual values from DESIGN.md and components that exist in the design source (those are requirements, not over-engineering). Design gaps and differences are reported as suggestions for the developer to accept or not; they never fail a Constitution Check or block a feature.
10. **Scope.** Only what the approved spec or task asks for. Out-of-scope findings go to `docs/debt.md`, which has an owner and is triaged at least every two weeks.

## Lessons

[Appended by `speckit.beyond.learn` after bugs: one line per lesson, `<YYYY-MM-DD> | <rule> | <bug slug>`. Review them when this file is next amended; promote recurring ones to principles or checks.]
