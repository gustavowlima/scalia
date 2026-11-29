// The panel's sender for the VM operations (T074): replica.start, replica.stop and disk.wipe, defined in
// packages/contracts/src/agent-operations.ts. One send is one operation to one VM over the agent link, and the answer is
// the agent's result. A refusal is a value, not a defect: the caller decides what the VM keeps.
import type { VmOperation } from "@scalia/contracts";
import { Context, Effect, Layer } from "effect";
import { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import type { AgentReply } from "@/databases/agent-restore-driver";

export type VmOperationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export type VmOperationSenderShape = {
  readonly send: (vmId: string, operation: VmOperation) => Effect.Effect<VmOperationResult>;
};

export class VmOperationSender extends Context.Service<VmOperationSender, VmOperationSenderShape>()(
  "api/vms/VmOperationSender",
) {}

// The agent sends back only the cause of a refusal (agent.result), so the fix the panel shows says where to read it.
const REFUSAL_FIX =
  "read the refusal in the journal of scalia-agent-exec.service on the VM; the VM keeps the state it had";

const toResult = (reply: AgentReply): VmOperationResult =>
  reply.ok ? { ok: true } : { ok: false, cause: reply.cause, fix: REFUSAL_FIX };

// Production: each send goes over the VM's agent link. A VM that does not answer ends in the transport's timeout, so a
// send never waits forever.
export const agentVmOperations = Layer.effect(
  VmOperationSender,
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    return {
      send: (vmId, operation) =>
        makeAgentTransport(vmId).pipe(
          Effect.provideService(AgentHub, hub),
          Effect.flatMap((send) => send(operation)),
          Effect.map(toResult),
        ),
    };
  }),
);

// Refuses every send with the cause. server.ts still provides it (see the report of the panel sender); tests use it where
// no agent is connected. Nothing is sent half-built, and a VM keeps the state it had when a step is refused.
export const unsupportedSend: VmOperationSenderShape["send"] = (_vmId, operation) =>
  Effect.succeed({
    ok: false as const,
    cause: `the panel does not send ${operation.op} to the agent`,
    fix: "provide agentVmOperations to the VM fleet instead of unsupportedVmOperations",
  });

export const unsupportedVmOperations = Layer.succeed(VmOperationSender, { send: unsupportedSend });
