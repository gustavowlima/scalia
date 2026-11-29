import { expect, test } from "bun:test";
import { AgentOperationEvent, type VmOperation } from "@scalia/contracts";
import { Effect, Layer, Schema } from "effect";
import type { OperationOutcome } from "@/agent/hub";
import { agentVmOperations, VmOperationSender } from "@/vms/operations";
import { recordingAgentHub } from "./support/agent-hub-fake";

const VM = "vm-1";
const digest = `sha256:${"a".repeat(64)}`;

const start: VmOperation = {
  op: "replica.start",
  replicaId: "web-1",
  imageDigest: digest,
  desiredVersion: 2,
};
const operations: ReadonlyArray<VmOperation> = [
  start,
  { op: "replica.stop", replicaId: "web-1" },
  { op: "disk.wipe", confirm: "erase-state-disk" },
];

// A hub that answers every operation with the outcome given, the way the agent's agent.result does.
const recordingHub = (outcome: OperationOutcome) => recordingAgentHub(() => outcome);

const sendOver = (hub: ReturnType<typeof recordingHub>, operation: VmOperation) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sender = yield* VmOperationSender;
      return yield* sender.send(VM, operation);
    }).pipe(Effect.provide(agentVmOperations.pipe(Layer.provide(hub.layer)))),
  );

test("the sender encodes each VM operation as the contract decodes it, and the agent's answer is the result", async () => {
  for (const operation of operations) {
    const hub = recordingHub({ ok: true });
    expect(await sendOver(hub, operation)).toEqual({ ok: true });
    expect(hub.published.length).toBe(1);
    const event = Schema.decodeUnknownSync(AgentOperationEvent)(hub.published[0]);
    expect(event.kind).toBe("operation");
    expect(event.operation).toEqual(operation);
  }
});

test("an agent refusal reaches the panel as the step's refusal, with its cause and a fix", async () => {
  const hub = recordingHub({ ok: false, cause: "replica web-1 already runs on this VM" });
  const result = await sendOver(hub, start);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.cause).toBe("replica web-1 already runs on this VM");
    expect(result.fix.length).toBeGreaterThan(0);
  }
});
