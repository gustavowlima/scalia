# Bug Assessment: disk.wipe leaves the edge certificates' private keys on disk

- **Slug**: wipe-keeps-edge-keys
- **Created**: 2026-11-29
- **Source**: `docs/debt.md` (row "`STATE_DIRS` ... não lista `/var/lib/scalia-caddy`"), checked against the code
- **Verdict**: valid
- **Severity**: high (a decommissioned edge keeps the private keys of every certificate it served)

## Symptom

`wipeState` (`apps/agent/src/exec/state-disk.ts`) removes `/var/lib/caddy`, the keys, the sealed copies and the replica units,
but not `EDGE_CERT_DIR` (`/var/lib/scalia-caddy/tls`), where agent-exec writes each certificate pair for Caddy. Expected: the wipe
removes it.

## Proposed Remediation

**Preferred**: `wipeState` removes `EDGE_CERT_DIR` with the rest of the state (tmpfiles recreates the empty directory at boot).

**Tests to add**: the wipe test also expects `EDGE_CERT_DIR` among the removed paths.
