# Feature Specification: Scalia runs on any Linux host; only the agent is installed

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's decision, 2026-11-29: "we must be agnostic to the operating system; we only ship our agent")
**Input**: Phase 1 assumed every VM boots a Scalia bootc image (images/bootc): the agent read the image digest from `bootc
status`, the panel recorded it at registration and marked the VM `drift` when a boot reported another one. The developer chose
to be agnostic to the operating system: operators bring their own Linux hosts, and Scalia installs only its agent.

## Decisions

- No Scalia OS image. The agent's units, users, runtime directories and settings ship as a package directory with an installer
  (`packaging/agent/install.sh`) for systemd hosts of the Debian/Ubuntu and Fedora/RHEL families.
- The host's operating system is reported for display only: distribution id, version and kernel (`/etc/os-release`,
  `uname -r`). A change of operating system or kernel (a routine upgrade) is not drift and does not isolate the VM.
- The agent needs these host tools: systemd, Podman, gVisor (`runsc`), nftables, WireGuard tools, cryptsetup, curl; an edge also
  needs Caddy. The installer refuses a host that lacks one, naming it and how to install it.
- The panel and its own services (Postgres, etcd, Zot) are installed the same way, as binaries or containers under systemd on any
  Linux host; no control image.

## User Scenarios & Testing

### User Story 1 - An operator turns an ordinary Linux VM into a Scalia worker (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a fresh Ubuntu or Fedora VM with the host tools, **When** the operator runs `install.sh` with the panel URL, the panel's
   CA and a registration token, **Then** the agent is installed and enabled, registers, and the VM becomes `ready`.
2. **Given** a host missing a tool (for example `runsc`), **Then** the installer stops before changing anything, and names the tool
   and the package that provides it.
3. **Given** a registered VM, **When** its operating system is upgraded and it reboots, **Then** it stays `ready`, and the panel
   shows the new version and kernel.

## Requirements

- **FR-001**: Registration and boot reports MUST carry the host's operating system as `{ id, version, kernel }` instead of an image
  digest.
- **FR-002**: The panel MUST NOT mark a VM `drift` because its operating system or kernel changed; it MUST show the reported values.
- **FR-003**: The agent MUST NOT need `bootc`.
- **FR-004**: `packaging/agent/install.sh` MUST check the host tools first and change nothing when one is missing; then install
  the binaries, the systemd units, the system users, the tmpfiles and sysctl settings, write the agent's environment file, and
  enable the units (Caddy only for an edge).
- **FR-005**: The installer MUST be safe to run again (an upgrade of the agent binaries keeps the VM's identity and state).

## Success Criteria

- **SC-001**: On a fresh OrbStack Ubuntu machine, `install.sh` installs the agent, the VM registers and takes replicas, with no
  Scalia OS image and no `bootc`.

## Out of Scope

- Hosts without systemd; non-Linux hosts; installing the host tools themselves (the installer names them).
- The `drift` state stays in the state machine but nothing sets it; a later integrity signal (the agent's own binaries) may use it.
