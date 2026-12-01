// The one fake of AgentHub for tests of the agent transport: it records each published event and answers each operation with
// what `answer` returns, the way the agent's agent.result does. Only the calls the transport makes do anything; the rest are inert.
import { Deferred, Effect, Layer, Stream } from "effect";
import { AgentHub, type OperationOutcome, type PublishedEvent } from "@/agent/hub";

export const recordingAgentHub = (answer: (event: PublishedEvent) => OperationOutcome) => {
  const published: PublishedEvent[] = [];
  // The VM each event was published to, in the same order as `published`.
  const targets: string[] = [];
  // Keyed by operation id: the transport registers each outcome before it publishes the operation.
  const pending = new Map<string, Deferred.Deferred<OperationOutcome>>();
  const layer = Layer.succeed(AgentHub, {
    publish: (vmId, event) =>
      Effect.gen(function* () {
        published.push(event);
        targets.push(vmId);
        if (event.kind === "operation") {
          const outcome = pending.get(event.operationId);
          if (outcome !== undefined) yield* Deferred.succeed(outcome, answer(event));
        }
        return published.length;
      }),
    expectOutcome: (_vmId, operationId) =>
      Effect.gen(function* () {
        const outcome = yield* Deferred.make<OperationOutcome>();
        pending.set(operationId, outcome);
        return outcome;
      }),
    ack: () => Effect.void,
    follow: () => Stream.empty,
    pushLogs: () => Effect.void,
    takenLogs: () => Effect.succeed(undefined),
    markLogsTaken: () => Effect.void,
    readLogs: () => Effect.succeed([]),
    revoke: () => Effect.void,
    isRevoked: () => Effect.succeed(false),
    complete: () => Effect.succeed(false),
  });
  return { layer, published, targets };
};
