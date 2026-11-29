# DESIGN.md · Scalia

> If this file and the code disagree, the code wins until the person decides. Note the conflict under Open questions.

## Product
Scalia is a self-hosted platform to deploy and run apps on your own servers (Docker, Caddy edge, WireGuard network, a Scalia agent per server). The web panel is the second client of `PanelRpc`, beside the CLI. Used on a laptop or desktop (1200 px frames). Main job: see at a glance what needs attention, then deploy a service and watch it reach "live".

## Audience and voice
Developers and platform/ops people of one organization (roles owner, admin, deployer, viewer). Technical, but the UI says the effect in plain words before the term ("Pause new deploys" for cordon, "Move services off" for drain). Interface in English; docs and specs in Portuguese. Environment default is `production`, never "prod".

## Mood
Words: calm, clear, operational. Never like: a noisy dashboard where everything is coloured; status pills everywhere; a copy of Railway, Openship or any other product's look.

## Brand
- Design system source: Doop canvas "Design System" https://design.beyondthebytes.com.br/c/tAq7hTzYlC (tokens, ~45 components, dark and light themes, plus contrast themes).
- Logo: "Rack em S" F1, three rounded bars offset into an S, middle bar primary blue, outer bars white on dark (https://design.beyondthebytes.com.br/a/YLgAgtJ8sf.svg). App icon: white bars on the blue tile.
- Primary: `#0a84ff` (dark) / `#007aff` (light). Font: Inter; mono: JetBrains Mono.
- Colour rule: neutral by default. Colour only carries meaning: red = failure, orange = warning or over a limit (meters from 60%), blue = in progress or the one primary action, green only on a status (its dot and its label, as the frame's Status component). The light theme's green is #1f7d36, which keeps the label at 4.5:1 or more on the surfaces. Avatars and chips are neutral.

## References
- Zorel canvas (https://design.beyondthebytes.com.br/c/QCZDK_vZug) — take: spacing and refinement; avoid: its specific content.
- Openship (screenshots) — take: what information a server, project and deploy screen should show; avoid: its layout and look.
- Railway (screenshots) — take: the set of service controls (scale, resources, replicas, regions); avoid: its look.

## Constraints
- Desktop first, 1200×800 frames; sidebar + header + island panel (`AppShell`), guided flows in `FlowShell` with steps under the header and back as "<" in the breadcrumb.
- Content width: `narrow` 712 px for lists, `wide` 880 px for two columns and charts.
- One primary button per screen, in the header or a drawer footer; row actions are secondary.
- Service configuration in a Drawer with tabs; a tab with something pending shows an orange dot.
- Problems first: lists group "Needs attention" on top; empty states always name the next action.
- WCAG 2.2 AA in both themes. Security of the browser (RNF-07): no tokens or secret values in storage, URL or logs.

## Decisions log
- 2026-11-27 — Icons: Tabler Icons (@tabler/icons-react), 16 px, stroke 1.8 — chosen over lucide.
- 2026-11-27 — Code base: shadcn/ui + Tailwind, restyled to the Doop tokens and components; screens use only `@/components` — keeps it componentized and accessible (Radix) without a second visual language.
- 2026-11-27 — Doop canvas is the design source (D-1) — design system already exists there.
- 2026-11-27 — Nav: Dashboard, Projects, Servers, Monitors, Activity; Settings at the bottom — "VMs" renamed to Servers.
- 2026-11-27 — Quiet colour rule (only failures and warnings coloured) — the first dashboard felt polluted.
- 2026-11-27 — Domains belong to a service; variables: lock icon for secrets, shared variables collapsible, no per-environment values on screen.
- 2026-11-27 — Logo F1 chosen, outer bars white.
- 2026-11-27 — Disabled action with the missing role instead of hiding it (D-6).

## Open questions
- Light theme: the prototype is drawn only in dark; light uses the same tokens (assumed) and has not been reviewed screen by screen.
- Motion: none defined yet (assumed: only for confirmations and live states).
