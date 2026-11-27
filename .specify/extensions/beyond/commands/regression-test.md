---
description: Write a failing test that reproduces the bug before any fix
---

Read `.specify/bugs/<slug>/assessment.md` and, if present, `decisions.md`.

1. Write the smallest test that reproduces the bug, with the project's existing test runner and next to similar tests:
   - logic bug (function, module, query): unit test;
   - bug visible at an interface (screen flow, endpoint, CLI command, event): a test at that interface (Playwright, HTTP integration test, process-level test...).
2. Run only that test. It must fail for the reason in the assessment. If it passes or fails for another reason, the diagnosis is wrong: say so and stop.
3. Print: root cause (file:line), test path, failure message. Ask: "Fix?" and wait.
4. Record the developer's answers (fix approach, approved expectation or baseline changes) in `.specify/bugs/<slug>/decisions.md` (the bug extension keeps `assessment.md` read-only), and read that file first in later sessions so they do not ask again.

This test is the bug's verification. Never weaken, skip or delete it later to make the fix pass.

**Cannot reproduce** (timing, production-only data, third-party outage): do not invent a test that passes trivially. Write in `assessment.md` why it cannot be reproduced and what will detect a recurrence (log with correlation id, alert, metric), then ask the developer to approve fixing without a regression test. On approval, append `<YYYY-MM-DD> | no regression test | <slug> | - | <reason>` to `.specify/memory/overrides.md`.
