---
description: Validate changed screens (visual baselines, design frame, accessibility, UI quality); runs from verify and after a bug fix
---

If no UI file changed against the base branch (styles, components, pages, templates), say so in one line and stop.

For each changed screen:

1. **Regression**: run its visual tests (`toHaveScreenshot`) and accessibility checks. A failing visual test is a regression to fix. If the change is intended, the developer approves updating that baseline only (`--update-snapshots` on those tests), and the approval is logged in `.specify/memory/overrides.md` with the reported baseline path.
2. **Design frame**, only when the AGENTS.md design source Tool is `figma`, `pencil` or `openpencil`, its MCP is available in this session and the screen has a frame (MCP unavailable: say so in one line and skip this step): capture the implemented screen with Playwright (a test screenshot or the Playwright MCP, with the app started by the config's webServer) and the frame through the design MCP (that node only, never the whole file). List the differences in layout, spacing, typography, color and states (hover, empty, error, loading) as suggestions with the proposed change, apply the ones the developer accepts, and continue. Design differences never block.
3. **Baseline**: once the screen matches (or, without a design source, once the developer approves how it looks), make sure a `toHaveScreenshot` assertion covers it, tagged like the other tests of this feature or bug, so later visual changes are caught without AI.
4. **Quality**: keyboard navigation, labels and visible focus; then always run `impeccable audit` on the changed UI files when Impeccable is installed, and report its findings. Only applying them is limited: apply what fits the spec or bug, never what contradicts the design frame; list the rest for the developer.

Report only failures, then one line per screen: `ok`, or what is still wrong.
