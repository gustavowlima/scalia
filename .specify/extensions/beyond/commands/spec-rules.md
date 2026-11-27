---
description: Rules for the spec about to be written (runs before speckit.specify)
---

Apply these rules to the spec you are about to write. They add to the core template; keep all of its sections.

- Write each FR as observable behavior ("When <trigger>, the system MUST <response>") and each SC as a measurable target. Mark an SC that can only be measured in production with "post-release". Avoid vague terms (fast, easy, intuitive, properly...): `checks.mjs spec` rejects them.
- Leave the Status line as Draft. It becomes `**Status**: Approved` only after someone on the team explicitly approves the spec; planning is blocked until then.
- After the core sections, add the sections below that apply, and delete the ones that do not:

```markdown
## Interfaces

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| screen / endpoint / command / event / API | name or route | frame link, or one line | empty, loading, invalid input, unauthorized, not found... | no / yes: how it is versioned or deprecated |

## Personal Data

- Data item: why it is needed, where it is stored, retention, who can see it

## Business Rules

(Mermaid flowchart; each decision or outcome node names the FR-xxx it implements.)

## Out of Scope

- item
```

- Interfaces is required when the feature adds or changes a screen, endpoint, command, event or public API. For a screen, when the project has a design source, find its frame in the design file through the design MCP, if available (a frame named like the screen), and propose the link for the developer to confirm; if there is none, leave "none" and suggest `impeccable shape`. Never block on a missing frame.
- Personal Data is required when the feature collects, stores or shows personal data. Business Rules is required when the feature has decisions or state.
