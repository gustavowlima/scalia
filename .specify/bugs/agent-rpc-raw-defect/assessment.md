# Bug Assessment: a defect in the agent RPC reaches the VM with its raw text

- **Slug**: agent-rpc-raw-defect
- **Created**: 2026-11-29
- **Source**: `docs/debt.md` (row "Defeito do RPC do agente ... não passa pelo `guardDefects`"), checked against the code
- **Verdict**: valid
- **Severity**: low (the receiver is our own agent behind mTLS, but a database or driver error can carry SQL or a host name)

## Symptom

The panel's procedures go through `guardDefects` (`apps/api/src/rpc/defects.ts`): a defect reaches the caller as its class name
and a fixed text, and the raw defect goes to the server log. The agent RPC handlers (`apps/api/src/agent/rpc.ts`: AgentRpc,
AgentLogsRpc, AgentMetricsRpc) do not, so a defect there goes to the VM with its raw message.

## Proposed Remediation

**Preferred**: wrap the three handler objects with `guardDefects`.

**Tests to add**: a store that dies with a message naming SQL and a host: the agent receives the fixed text, not the message.
