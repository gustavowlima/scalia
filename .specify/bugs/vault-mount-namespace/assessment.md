# Bug Assessment: vault refused under systemd, mount listed twice

- **Slug**: vault-mount-namespace
- **Created**: 2026-11-29
- **Source**: found while installing the agent as systemd services on the test VM (T089 preparation)
- **Verdict**: valid
- **Severity**: high

## Symptom

Under `scalia-agent-exec.service`, every vault use is refused with `volume-missing`: "/var/lib/scalia-exec/sealed is mounted from "/dev/mapper/scalia-state\n/dev/mapper/scalia-state", not from /dev/mapper/scalia-state". The panel link never starts. Run by hand (no unit), the same binary works.

## Reproduction

1. Open the state volume with `scalia-state-luks.service`.
2. Start `scalia-agent-exec.service` (its `PrivateTmp=yes` and `ProtectHome=yes` give it a mount namespace).
3. Inside that namespace, `findmnt -n -o SOURCE --mountpoint /var/lib/scalia-exec/sealed` prints the source twice (`shared,slave`, the namespace copy and the propagated mount). On the host it prints it once.

## Suspected Code Paths

- `apps/agent/src/exec/seal.ts` `requireVolume`: `mounted.output === volumeSource` compares the whole output with one line.

## Root Cause Hypothesis

Confidence: high (seen with `nsenter` on the test VM). The guard assumes `findmnt` prints one line per mount point; inside a service mount namespace it prints one line per mount entry, and the entry is duplicated.

## Proposed Remediation

Accept the output when it has at least one line and every line is the state volume's device. Keep refusing when any line is another source: a different filesystem stacked on the mount point would receive the writes.

**Tests**: two lines of the volume device are accepted; the volume with `tmpfs` stacked on it is refused.
