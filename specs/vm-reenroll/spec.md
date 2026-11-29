# Feature Specification: a VM whose certificate expired enrolls again, keeping its identity

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29)
**Input**: An agent certificate lives 24 h and renews over the link from half its life. With the panel away longer than
that, the certificate expires and the VM can never reach the panel again: it keeps serving, but nothing can manage it
(docs/debt.md; T028; the T089 test VM is in this state). The options were a grace window for renewal, a longer validity, or a
guided re-enrollment. The recommended one keeps the authentication as strong as the first registration: re-enrollment with a
new token the operator issues.

## User Scenarios & Testing

### User Story 1 - An operator brings back a VM whose certificate expired (Priority: P1)

An owner or admin issues a registration token for the existing VM (`scalia vm token --vm <name>`), puts it in the VM's agent
environment and restarts the agent. The VM gets a new certificate under the same VM id, with its name, roles, address block,
mesh address, replicas and drift baseline unchanged.

**Acceptance Scenarios**:

1. **Given** a token issued for VM X, **When** an agent registers with it, **Then** the panel signs a certificate for X and
   creates no new VM; the response names X.
2. **Given** the token was issued for a VM of another organization, or for a decommissioned VM, or for no known VM, **Then**
   the registration is refused and the token is not used up.
3. **Given** an agent whose stored certificate has expired and a registration token in its environment, **When** it starts,
   **Then** it registers again and writes the new identity; with a certificate still valid it does not.

### Edge Cases

- The token is single use and expires like any registration token.
- A re-enrollment records the VM's current WireGuard key, endpoint and delivery key (they may be new after a reinstall) and
  host facts; it does not reset the expected OS digest.

## Requirements

- **FR-001**: `vm.createRegistrationToken` MUST accept an optional VM id; the token is then bound to that VM.
- **FR-002**: When a bound token registers, the system MUST sign the certificate for the bound VM and update its WireGuard key,
  endpoint, delivery key and capabilities, and MUST NOT create a VM, change its block, mesh address, roles, name or expected
  digest.
- **FR-003**: A bound token MUST be refused, without being claimed, when its VM is unknown, in another organization than the
  token's, or decommissioned.
- **FR-004**: agent-net MUST register again at start when its stored certificate has expired and a registration token is set.
- **FR-005**: The CLI MUST offer `vm token --vm <name>`, which takes the roles from the VM.

## Success Criteria

- **SC-001**: A VM whose certificate expired reaches the panel again after a re-enrollment, with the same VM id.

## Out of Scope

- A grace window for renewing an expired certificate, and a longer validity.
