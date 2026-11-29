# Feature Specification: WireGuard mesh between the VMs of an organization

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed autonomously, 2026-11-29)
**Input**: The panel never configured `wg0` (`renderWireguardPeers` was never called, docs/debt.md 2026-11-29): edges have a mesh
address and enter the ruleset, but cannot reach replicas through the tunnel. Found blocking the OrbStack multi-machine validation.

## User Scenarios & Testing

### User Story 1 - An edge reaches the replicas of every worker (Priority: P1)

An operator registers worker and edge VMs. With no manual WireGuard step, each VM gets the others as peers, and the edge reaches a
replica on any worker through the tunnel.

**Acceptance Scenarios**:

1. **Given** two registered VMs of one organization, **When** either sends its boot report, **Then** the panel sends each VM a
   `wireguard.apply` whose peers are the other VMs (their key, endpoint, mesh address and replica block).
2. **Given** a peer in the config, **When** the agent applies it, **Then** the VM routes the peer's mesh address and replica block
   through `wg0`.

### Edge Cases

- A VM with no recorded key, endpoint, mesh address or replica block is not a peer, and the others still get theirs.
- A VM of another organization is never a peer.

## Requirements

- **FR-001**: When a VM registers, the system MUST record its WireGuard public key and its endpoint: the address the registration
  came from (the TLS terminator's X-Forwarded-For) on port 51820.
- **FR-002**: When a VM sends its boot report, the system MUST send every VM of its organization a `wireguard.apply` with its own
  mesh address and, as peers, every other VM of the organization that has a key, an endpoint, a mesh address and a replica block.
- **FR-003**: When the agent applies a WireGuard config, the system MUST bring `wg0` up and route each peer's AllowedIPs through it.
- **FR-004**: When a VM lacks one of the peer facts, the system MUST leave it out of the peers and still configure the others.

## Success Criteria

- **SC-001**: On a cluster of three VMs, the edge reaches a replica on each worker through `wg0` with no manual step.

## Business Rules

```mermaid
flowchart TD
  A[Boot report of VM X] --> B[VMs of X's organization]
  B --> C{Has key, endpoint, mesh address and block?}
  C -- no --> D[Not a peer - FR-004]
  C -- yes --> E[Peer of every other VM - FR-002]
  E --> F[wireguard.apply to each VM - FR-002]
  F --> G[Agent: wg0 up and routes - FR-003]
```

## Assumptions

- The VMs reach each other on the address they register from (one private network); a VM behind NAT needs a declared endpoint
  (out of scope).

## Out of Scope

- Removing the routes of a peer that left the organization.
- An endpoint the VM declares itself.
