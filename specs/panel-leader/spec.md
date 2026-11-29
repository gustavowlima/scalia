# Feature Specification: one active panel at a time

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29: "Prossiga até tudo estar 100%")
**Input**: found while validating spec control-install. With two panels running, a deploy issued on c2's panel never reached a VM
whose agent link was on c1's panel: the agent hub (`apps/api/src/agent/hub.ts`) is in memory per process. The panel's background
work (certificate renewals, deploy resumes, restore workflows) would also run on both panels at once.

## Decisions

- One panel is active at a time: the one that holds a Postgres advisory lock on a session of its own. The other waits for the lock
  before it serves anything. The lock goes with its session, so a panel that dies, or loses the database, lets the other take over.
- The active panel checks its lock session every few seconds and exits when it is gone (a Postgres failover ends it); systemd
  starts it again, and it waits for the lock like the other.
- Each node's panel proxy sends a request to its local panel when that one is active, or else to the other node's proxy over an
  internal mTLS site (certificates from the control bundle, `CN=panel-peer`), which forwards to its own panel. The client
  certificate subject the first proxy read travels in `X-Client-Cert-Subject`, trusted only from a peer proxy.
- Agents and the CLI keep one panel address; either node's proxy reaches the active panel.

## Requirements

- **FR-001**: A panel MUST NOT serve before it holds the leader lock; a second panel on the same database MUST wait.
- **FR-002**: When the active panel's lock session ends, it MUST exit, and the waiting panel MUST take the lock and serve.
- **FR-003**: Either node's proxy MUST reach the active panel, keeping the agent's certificate subject.

## Success Criteria

- **SC-001**: On the OrbStack HA control plane, a deploy issued through either node reaches an agent linked through the other, and
  stopping the active node moves the panel to the other one.

## Out of Scope

- A shared agent hub with both panels active; a virtual IP for the panel address.
