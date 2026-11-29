# Bug Assessment: on Podman 4.9 a replica started by systemd is refused by UserNS=auto

- **Slug**: podman4-userns-systemd
- **Created**: 2026-11-29
- **Source**: e2e on scalia-w3 (Ubuntu 24.04, Podman 4.9.3)
- **Verdict**: valid
- **Severity**: high (no replica or database starts on Ubuntu 24.04 LTS's Podman)

## Report

Every replica unit on w3 failed: `creating container storage: the container needs a user namespace with size 67278 that is
bigger than the maximum value allowed with userns=auto 65536`. The same `podman run --userns auto` from a shell starts; under
`systemd-run` it fails the same way. With `--userns auto:size=65536` it starts under systemd too. Podman 5 (w1, w4) is not
affected.

## Symptom

`UserNS=auto` lets Podman 4.9 size the namespace itself, and under systemd it asks for more than the auto maximum. Expected: a
replica starts on every supported Podman.

## Suspected Code Paths

- `packages/contracts/src/replica-unit.ts` — renders `UserNS=auto`; the unit rule accepts only `auto`.
- `apps/agent/src/exec/postgres.ts` — the database unit renders `UserNS=auto` too.

## Root Cause Hypothesis

Podman 4.9's automatic size computation under a systemd service exceeds `auto-userns-max-size`. An explicit size skips the
computation. Confidence: high (reproduced both ways on w3).

## Proposed Remediation

**Preferred**: one value, `UserNS=auto:size=65536` (the size Podman 5 picks), rendered for replicas and databases. The unit
rule and the generated-flag check accept it, and still accept plain `auto`, so units installed before the change stay valid.
`install.sh` goes back to requiring Podman 4.4.

**Files likely to change**: `packages/contracts/src/replica-unit.ts`, `apps/agent/src/exec/postgres.ts`,
`packages/contracts/test/replica-unit.test.ts`, `apps/agent/test/postgres.test.ts`, `packaging/agent/install.sh`, docs.

**Tests to add or update**: the rendered unit and the flag check carry the explicit size. The rendered text and the refusal
message of the existing contract tests change (approved, see decisions.md).
