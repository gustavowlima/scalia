import { expect, test } from "bun:test";
import { type AgentMetricSample, AgentMetricsRpc } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { AgentHub } from "@/agent/hub";
import { agentHandlers, CertificateIssuer } from "@/agent/rpc";
import { MetricsStore, MetricsUnavailable } from "@/observability/metrics-store";
import { UNEXPECTED_CAUSE } from "@/rpc/defects";
import { createInMemoryStore, PanelStore } from "@/rpc/store";

// T079, the panel's side of agent.metrics: a VM writes the series of its own replicas only.
const MINE = "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b-0";
const THEIRS = "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b-1";

const sample = (replicaId: string): AgentMetricSample => ({
  replicaId,
  at: 1_700_000_000_000,
  cpuSeconds: 1,
  memoryBytes: 2,
  ioReadBytes: 3,
  ioWriteBytes: 4,
  restarts: 0,
});

const asVm = async (
  samples: ReadonlyArray<AgentMetricSample>,
  storeAnswer: Effect.Effect<void, MetricsUnavailable> = Effect.void,
) => {
  const store = createInMemoryStore();
  await store.replicas.put({ id: MINE, vmId: "vm-1" });
  await store.replicas.put({ id: THEIRS, vmId: "vm-2" });
  const written: Array<{ vmId: string; samples: ReadonlyArray<AgentMetricSample> }> = [];
  const metrics = Layer.succeed(MetricsStore, {
    write: (vmId, batch) =>
      Effect.sync(() => void written.push({ vmId, samples: batch })).pipe(
        Effect.andThen(storeAnswer),
      ),
    range: () => Effect.succeed([]),
  });
  const exit = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(AgentMetricsRpc);
        return yield* client["agent.metrics"]({ samples: [...samples] });
      }),
    ).pipe(
      Effect.provide(
        agentHandlers("vm-1").pipe(
          Layer.provideMerge(AgentHub.layer),
          Layer.provideMerge(Layer.succeed(PanelStore, store)),
          Layer.provideMerge(metrics),
          Layer.provideMerge(
            Layer.succeed(CertificateIssuer, { renew: () => Effect.die("unused") }),
          ),
        ),
      ),
      Effect.exit,
    ),
  );
  return { exit, written };
};

test("the samples of the VM's own replicas are written with the VM's id", async () => {
  const { exit, written } = await asVm([sample(MINE)]);
  expect(exit._tag).toBe("Success");
  expect(written).toEqual([{ vmId: "vm-1", samples: [sample(MINE)] }]);
});

test("a batch naming another VM's replica is refused whole, and nothing is written", async () => {
  const { exit, written } = await asVm([sample(MINE), sample(THEIRS)]);
  expect(exit._tag).toBe("Failure");
  expect(String(exit._tag === "Failure" ? exit.cause : "")).toContain(THEIRS);
  expect(written).toEqual([]);
});

test("a store that does not answer loses the batch, but the agent's call succeeds", async () => {
  const { exit, written } = await asVm(
    [sample(MINE)],
    Effect.fail(new MetricsUnavailable({ cause: "connection refused", fix: "start it" })),
  );
  expect(exit._tag).toBe("Success");
  expect(written.length).toBe(1);
});

// Bug agent-rpc-raw-defect: a defect in an agent procedure (a driver or database error) reached the VM with its raw message.
// It now goes through guardDefects, like the panel's procedures: the VM gets the fixed text, and the raw defect is logged.
test("a defect in an agent procedure reaches the VM as the fixed text, without its raw message", async () => {
  const { exit } = await asVm(
    [sample(MINE)],
    Effect.die(new Error("SELECT * FROM vm at db.internal:5432")),
  );
  expect(exit._tag).toBe("Failure");
  const text = JSON.stringify(exit);
  expect(text).not.toContain("db.internal");
  expect(text).toContain(UNEXPECTED_CAUSE);
});
