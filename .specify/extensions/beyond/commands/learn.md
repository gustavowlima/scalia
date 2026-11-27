---
description: After a verified bug fix, turn the cause into a project lesson or a proposed check, so the same class of bug does not come back
---

Run only when `.specify/bugs/<slug>/test.md` has the verdict `verified`; otherwise skip in one line.

Read `assessment.md` and `test.md` of the bug. Answer in at most 3 lines: could a rule or an automated check have prevented this class of bug?

- **No** (one-off, external cause): say so and stop.
- **A rule for this project**: propose one line and wait for the developer's ok. On ok, append `<YYYY-MM-DD> | <rule> | <slug>` to the Lessons section of `.specify/memory/constitution.md` (create the section if missing). Never edit the other sections here.
- **A pattern a script could detect** (in any project): propose it as an issue for the Beyond-cli repo (title, pattern, example from this bug). Do not change the installed kit.

If the Lessons section already has 3 or more lines about the same theme, point it out: it is ready to become a principle or a check.
