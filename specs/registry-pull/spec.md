# Feature Specification: VMs pull images from Zot with their own certificate

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29: "Prossiga até tudo estar 100%")
**Input**: task T026, pending part: "pull por mTLS no agente (`/etc/containers/certs.d`)". The Zot proxy (spec control-install)
maps a client certificate `CN=vm-<id>` to Zot's read-only user, but no VM presents one: Podman pulls without a client certificate
and the proxy answers 403.

## Decisions

- The VM presents its identity certificate (the panel link's, renewed every 12 h). No second key pair.
- The identity key stays sealed on disk (ADR-019): agent-exec writes the key, the certificate and the CA to a RAM directory
  (`/run/scalia/registry/<host>`), and `/etc/containers/certs.d/<host>/` holds links to them. A reboot clears the RAM copy; the
  agent writes it again at start.
- The registry host is the operator's setting (`SCALIA_REGISTRY_HOST`, `install.sh --registry-host`); unset, nothing is written.
- The CA is the panel's (`SCALIA_PANEL_CA_FILE`): the control CA signs both the panel proxy's and the Zot proxy's certificates.

## User Scenarios & Testing

### User Story 1 - A VM pulls a replica image through the Zot proxy (Priority: P1)

1. **Given** a VM installed with `--registry-host zot.example.com:5443`, **When** it registers, **Then** Podman on it presents the
   VM's certificate to the Zot proxy and pulls an image by digest.
2. **Given** the certificate is renewed, **Then** the next pull presents the new one.
3. **Given** the VM reboots, **Then** the credentials are written again from the sealed key, and nothing of the key is on disk.

## Requirements

- **FR-001**: With `SCALIA_REGISTRY_HOST` set, agent-net MUST send agent-exec the registry host and the current certificate at
  start and whenever `identity.json` changes.
- **FR-002**: agent-exec MUST write the identity key (from the vault), the certificate and the panel CA to
  `/run/scalia/registry/<host>/` (key 0600) and point `/etc/containers/certs.d/<host>/{client.key,client.cert,ca.crt}` at them.
- **FR-003**: agent-exec MUST refuse a host that is not `hostname[:port]` and a certificate that is not one PEM certificate.

## Success Criteria

- **SC-001**: On OrbStack, a VM of the HA control plane pulls an image from Zot through the proxy with its own certificate, and an
  image pushed by CI with the `ci-push` certificate.

## Out of Scope

- Replacing the e2e registry used by the earlier runs; Zot replication between the two control nodes (they share the bucket).
