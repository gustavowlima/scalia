// The AgentTransport the restore driver uses (T068, T028): an operation becomes a numbered event on the VM's sync
// stream, and the call waits for the agent's agent.result for it. The wait has a limit: a point-in-time restore runs
// for minutes, so the limit is long, and a timeout is a refusal of that step, not a guess about its outcome.

import type { AgentOperation } from "@scalia/contracts";
import { Deferred, Duration, Effect, Option } from "effect";
import { AgentHub } from "@/agent/hub";
import type { AgentReply } from "@/databases/agent-restore-driver";
import { agentRestoreDriver } from "@/databases/agent-restore-driver";
import type { RestoreDriver } from "@/databases/restore";

export const OPERATION_TIMEOUT = Duration.minutes(30);

// One operation of the closed list, sent to one VM. Any operation fits; the restore driver's narrower type is a subset.
export type AgentSender = (operation: AgentOperation) => Effect.Effect<AgentReply>;

// Builds the transport for one VM. The hub is read once here, so the returned function needs no context.
export const makeAgentTransport = (vmId: string): Effect.Effect<AgentSender, never, AgentHub> =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const send: AgentSender = (operation) =>
      Effect.gen(function* () {
        const operationId = crypto.randomUUID();
        // The Deferred is registered before the event is published, so an answer cannot arrive before anyone waits.
        const outcome = yield* hub.expectOutcome(vmId, operationId);
        yield* hub.publish(vmId, { kind: "operation", operationId, operation });
        const reply = yield* Deferred.await(outcome).pipe(Effect.timeoutOption(OPERATION_TIMEOUT));
        const timedOut: AgentReply = {
          ok: false,
          cause: `the agent did not report the result of ${operation.op} within ${Duration.toMinutes(OPERATION_TIMEOUT)} minutes`,
        };
        return Option.getOrElse(reply, () => timedOut);
      });
    return send;
  });

// The restore driver for the database host VM: the one factory the RPC wiring needs. The restore job awaits a Promise
// port, so the caller runs this with Effect.runPromise once per restore (apps/api/src/index.ts shows the call site).
export const restoreDriverOnVm = (input: {
  readonly vmId: string;
  readonly stanza: string;
  readonly portFor: (instanceId: string) => number;
}): Effect.Effect<RestoreDriver, never, AgentHub> =>
  Effect.map(makeAgentTransport(input.vmId), (send) =>
    agentRestoreDriver({ stanza: input.stanza, send, portFor: input.portFor }),
  );
