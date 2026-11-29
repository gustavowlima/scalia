# Documentation

Index of the `docs/` folder.

| Document | Content |
|---|---|
| [debt.md](debt.md) | Scope debt: what was left out of this phase and when to revisit it. |
| [operations/install.md](operations/install.md) | Installation: what the operator prepares, the order of steps, and what `scalia init` will do. |
| [operations/runbook-restore.md](operations/runbook-restore.md) | Point-in-time restore of a database: request, validation, confirmation, discard. |
| [operations/runbook-vm.md](operations/runbook-vm.md) | VMs: enrollment, states, drift, cordon, drain, maintenance, decommission, unreachable VMs. |
| [operations/processes.md](operations/processes.md) | The panel and the agent: start, variables and defaults, refusals, systemd units, first-boot order. |
| [operations/panel-proxy.md](operations/panel-proxy.md) | Decision: mTLS proxy in front of the panel, registration without a certificate, test run. |
| [operations/caddy-version.md](operations/caddy-version.md) | Caddy 2.11.9: the configs the repo generates, validated on that version, and the findings. |
| [operations/ci.md](operations/ci.md) | CI image builds with Buildah (no Docker), the pinned actions, and what the change dropped. |

Architecture and decision records live at the repository root: `PRD — PaaS seguro self-hosted.md` and `ADRs — PaaS seguro self-hosted.md`.

The runbooks mark as pending what the API does not do yet, with the task number from `specs/001-foundation-mvp/tasks.md`. When a task is done, update the matching page.
