import { expect, test } from "bun:test";
import type { AgentOperation } from "@scalia/contracts";
import { Effect } from "effect";
import { asResult, decodeRequest, runOperation } from "@/exec/agent-exec";
import { fakeHost } from "./support/fake-host";

const INSTANCE = "0d6c3f2e-1b7a-4e8d-9c4f-2a5b6c7d8e9f";

// The operation is the Effect; the Result is read here, at the test edge.
const recordingHost = (answer?: Parameters<typeof fakeHost>[0]) => {
  const host = fakeHost(answer);
  const run = (op: AgentOperation) =>
    Effect.runPromise(asResult(runOperation(op)).pipe(Effect.provide(host.layer)));
  return { run, calls: host.calls };
};

test("the planner refuses a request whose fields could reach a shell or a path", () => {
  const hostile = [
    { op: "pitr.discard", instance: "../../etc" },
    { op: "pitr.discard", instance: `${INSTANCE}; rm -rf /` },
    {
      op: "pitr.restore",
      instance: INSTANCE,
      source: INSTANCE,
      pointInTime: "2026-11-27 22:49:36",
    },
    {
      op: "pitr.restore",
      instance: INSTANCE,
      source: "db;reboot",
      pointInTime: "2026-11-27T22:49:36Z",
    },
    { op: "pitr.switch", instance: INSTANCE, source: "../../etc" },
    { op: "bridge.apply", name: "eth0", address: "10.0.0.1/24", mtu: 1500 },
    { op: "bridge.apply", name: "scalia-1234abcd", address: "10.0.0.1/24; reboot", mtu: 1500 },
  ];
  for (const request of hostile) {
    const decoded = decodeRequest(JSON.stringify(request));
    expect(decoded.ok).toBe(false);
  }
});

test("a bridge that already exists is the desired state, not a failure", async () => {
  // The bridge is a Podman network now (planBridge): podman answers "already exists" when it is there.
  const { run, calls } = recordingHost((args) =>
    args[0] === "podman" && args[1] === "network" && args[2] === "create"
      ? {
          exitCode: 125,
          output: "Error: network name scalia-1234abcd already used: network already exists",
        }
      : { exitCode: 0, output: "" },
  );
  const result = await run({
    op: "bridge.apply",
    name: "scalia-1234abcd",
    address: "10.200.8.1/27",
    mtu: 1380,
  });
  expect(result.ok).toBe(true);
  expect(calls.length).toBe(1);
});

test("a bridge command that fails for another reason stops the operation", async () => {
  const { run, calls } = recordingHost((args) =>
    args[0] === "podman" && args[1] === "network" && args[2] === "create"
      ? { exitCode: 1, output: "Permission denied" }
      : { exitCode: 0, output: "" },
  );
  const result = await run({
    op: "bridge.apply",
    name: "scalia-1234abcd",
    address: "10.200.8.1/27",
    mtu: 1380,
  });
  expect(result.ok).toBe(false);
  expect(calls.length).toBe(1);
});
