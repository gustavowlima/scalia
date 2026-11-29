# Runbook: VMs

Status: **partial**. The rules are in pure functions under `apps/api/src/vms/`. Cordon, uncordon, drain planning, decommission checks and enrollment-token issuing are wired in the API. Enrollment is wired in the agent (registration, then the link with the VM's certificate). Some operations still do not run end to end (T028 on a control VM, T062, T073, T074, T075). Each section says what exists.

## 1. Enroll a VM

1. Issue the token. The `vm.createRegistrationToken` procedure issues it, with roles (`worker`, `edge`, `control`, `builder`) and an expiry time. `scalia vm token` exists, but it still refuses: it takes neither roles nor an expiry (T075).
2. Token rules (`apps/api/src/vms/registration.ts`):
   - the expiry must be later than now and at most 24 hours away;
   - the token is shown once; the panel stores only its SHA-256 hash;
   - the token is single use: once used, it no longer works; an expired token is refused.
3. On the VM, the agent sends the token, the CSR public key, the capabilities (`kvm`, `vtpm`, `cpus`, `memoryMb`, `diskMb`), and the host's operating system (`{ id, version, kernel }`, from `/etc/os-release` and `uname -r`; spec `os-agnostic-hosts`). The panel answers with the certificate, the `vmId`, and the panel version (`apps/agent/src/net/registration.ts`, `apps/agent/src/net/report.ts`).
4. The panel takes the registration at `POST /agent/register` (`apps/api/src/agent/register.ts`) and claims the token only after the certificate is signed. The claim is one row in the `registration_claim` table, keyed by the token hash, so a restart does not make a used token usable again (`apps/api/src/agent/registration-claims.ts`). On the VM, the agent takes the token from `SCALIA_REGISTRATION_TOKEN` and the panel URL from `SCALIA_PANEL_URL`, both in `/etc/scalia/agent.env` (see [processes.md](processes.md#2-agent)). Remove the token line from that file after the VM has registered, then restart `scalia-agent-net.service`. The panel link starts after registration, with the VM's certificate. The end-to-end run on a control VM is still pending (T028).
5. Enrollment needs the exec group. `agent-net` reaches the root `agent-exec` only through its socket, `/run/scalia/agent-exec.sock`, which is `root:scalia-agent` with mode `0660`. The group comes from `packaging/agent/sysusers.d/scalia-agent.conf`; `agent-exec` refuses to start when `SCALIA_EXEC_GROUP` (default `scalia-agent`) does not exist. Check with `getent group scalia-agent` and `ls -l /run/scalia/agent-exec.sock` before the first registration, and see [processes.md](processes.md#settings-agent-exec).

## 2. States

| State | Meaning | Can move to |
|---|---|---|
| `registering` | Enrolling; no verified state yet | `ready` |
| `ready` | Accepts replicas | `cordoned`, `unreachable`, `drift` |
| `drift` | Reserved; nothing sets it (an OS or kernel change is not drift) | `ready`, `cordoned` |
| `cordoned` | No new work | `ready`, `draining`, `maintenance` |
| `draining` | Replicas leaving | `cordoned`, `maintenance`, `decommissioned` |
| `maintenance` | Under maintenance | `ready`, `decommissioned` |
| `unreachable` | No contact for more than 60 s | `ready`, `decommissioned` |
| `decommissioned` | Removed; final state | none |

Any change outside this table is refused (`packages/domain/src/states.ts`).

## 3. Operating system

- The operator chooses and upgrades the operating system; Scalia ships only its agent (spec `os-agnostic-hosts`).
- Each registration and boot report records the distribution, version and kernel on the VM (`scalia vm list` shows them). An upgrade keeps the VM `ready`.
- The `drift` state stays in the state machine for a later integrity signal; nothing sets it today. A VM in `drift` would receive no replicas (RF-53).

## 4. Cordon, drain, maintenance and decommission

Usual order: cordon, drain, maintenance (if needed), then decommission.

- Cordon: `scalia vm cordon <vm>`. The VM stops receiving new work. Wired in the API.
- Drain: `scalia vm drain <vm>`. Only works from `cordoned`. Each replica is recreated on another VM before the old one is removed. If no target VM outside the drain exists, the operation is refused. The API computes the plan and then answers "not implemented" (T074). The minimum replica check is off until the spec defines the rule.
- Maintenance: `scalia vm maintenance <vm> --enable` enters maintenance from `cordoned` or `draining`. `--no-enable` returns to `ready`. Pending: the `vm.maintenance` procedure is not implemented, and leaving maintenance has no procedure in the contract (T075).
- Decommission: `scalia vm decommission <vm>`. It asks for confirmation; `--yes` skips the prompt. The API refuses if the VM is not in `draining`, `maintenance` or `unreachable`, and refuses while replicas still run on it. After those checks the operation answers "not implemented": disk cleanup and certificate revocation are not connected (T074). Finish the drain before decommissioning.

## 5. VM unreachable for more than 60 seconds

- The panel marks a VM `unreachable` when there is no contact for more than 60 s (`apps/api/src/vms/presence.ts`). Pending: the check is not connected to the agent and the panel yet (T062).
- The VM's apps stay up while the VM is running. The agent restarts apps without the panel (RNF-14). A panel outage does not stop traffic (ADR-002).
- What to do:
  1. Check that the VM is running and that the route to the WireGuard mesh works (ADR-012).
  2. When the VM talks to the panel again, it can return to `ready`. On return, the panel sends new state only if its version is higher than the VM's, so each version is applied once (RNF-32).
  3. If the VM does not come back, decommission it from `unreachable`. Cleaning up the VM is still pending (T074).
- There is no command to mark a VM as unreachable or to force `ready`.
