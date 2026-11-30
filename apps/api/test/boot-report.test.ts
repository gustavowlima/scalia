import { expect, test } from "bun:test";
import { AGENT_BOOT_REPORT_PATH } from "@scalia/contracts";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { HttpServer } from "effect/http";
import { AgentHub, type PublishedEvent } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { createIntermediateCa, createRootCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { makeServerLayer } from "@/server";

const UBUNTU = { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" };

// The real server with the agent routes, and one VM in the store in the given state.
const withPanel = async (
  state: "ready" | "registering",
  run: (
    base: string,
    store: ReturnType<typeof createInMemoryStore>,
    published: () => Promise<ReadonlyArray<PublishedEvent>>,
  ) => Promise<void>,
) => {
  const store = createInMemoryStore();
  await store.vms.put({ id: "vm1", orgId: "org-1", name: "vm1", roles: ["worker"], state });
  const root = await createRootCa("test root");
  const intermediate = await createIntermediateCa(root, "test intermediate");
  const hubLayer = AgentHub.layer;
  const runtime = ManagedRuntime.make(
    makeServerLayer(0, {
      store,
      agent: {
        hub: hubLayer,
        issuer: certificateIssuerLayer(intermediate).pipe(
          Layer.provide(Layer.mergeAll(Layer.succeed(PanelStore, store), hubLayer)),
        ),
        store,
        panelVersion: "9.9.9",
      },
    }),
  );
  try {
    const server = await runtime.runPromise(HttpServer.HttpServer);
    if (server.address._tag === "UnixPathAddress") throw new Error("expected a TCP listener");
    // The events the panel published to vm1 within half a second: the operations it sent the VM.
    const published = () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const hub = yield* AgentHub;
          const events = yield* Stream.runCollect(
            hub.follow("vm1", 1).pipe(Stream.interruptWhen(Effect.sleep("500 millis"))),
          );
          return events.map((item) => item.event);
        }),
      );
    await run(`http://127.0.0.1:${server.address.port}`, store, published);
  } finally {
    await runtime.dispose();
  }
};

const report = (
  base: string,
  subject: string | undefined,
  os = UBUNTU,
  replicas?: ReadonlyArray<string>,
) =>
  fetch(`${base}${AGENT_BOOT_REPORT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(subject === undefined ? {} : { "x-client-cert-subject": subject }),
    },
    body: JSON.stringify({
      os,
      kvm: true,
      vtpm: true,
      cpus: 4,
      memoryMb: 8192,
      diskMb: 100000,
      ...(replicas === undefined ? {} : { replicas }),
    }),
  });

// spec os-agnostic-hosts (FR-002): an upgraded host (another version, another kernel) stays ready, and the panel shows what it runs.
test("a boot report from an upgraded host keeps the VM ready and records the operating system it runs", async () => {
  await withPanel("ready", async (base, store) => {
    expect(await (await report(base, "CN=vm-vm1")).json()).toEqual({ state: "ready" });
    const upgraded = { id: "ubuntu", version: "26.04", kernel: "7.0.0-1-generic" };
    const response = await report(base, "CN=vm-vm1", upgraded);
    expect(await response.json()).toEqual({ state: "ready" });
    const vm = await store.vms.get("vm1");
    expect(vm?.state).toBe("ready");
    expect(vm?.os).toEqual(upgraded);
  });
});

test("the first boot report of a registering VM makes it ready", async () => {
  await withPanel("registering", async (base, store) => {
    expect(await (await report(base, "CN=vm-vm1")).json()).toEqual({ state: "ready" });
    expect((await store.vms.get("vm1"))?.state).toBe("ready");
  });
});

test("the boot report route refuses a call without a VM certificate, and an unknown VM", async () => {
  await withPanel("ready", async (base) => {
    expect((await report(base, undefined)).status).toBe(401);
    expect((await report(base, "CN=vm-ghost")).status).toBe(404);
  });
});

// Bug (assessed 2026-11-28, sc004 run): the boot report carries the hardware facts, but the panel never stored them, so the
// scheduler found no capacity on any VM ("no VM can host replica"). The report is the record of the VM's facts.
test("the boot report records the VM's hardware facts, so the scheduler can place replicas on it", async () => {
  await withPanel("ready", async (base, store) => {
    const res = await report(base, "CN=vm-vm1");
    expect(res.status).toBe(200);
    expect((await store.vms.get("vm1"))?.capabilities).toEqual({
      kvm: true,
      vtpm: true,
      cpus: 4,
      memoryMb: 8192,
      diskMb: 100000,
    });
  });
});

// Bug orphan-replicas-after-reenroll: a host registered again under a new VM id kept running the replicas of its previous
// registration, and the panel refused every metrics batch from it. The report that finishes the registration names what the
// host runs; the panel stops what it has no record of on this VM, and only that.
test("the registering boot report stops the replicas the panel has no record of on the VM, and keeps the known one", async () => {
  await withPanel("registering", async (base, store, published) => {
    await store.replicas.put({ id: "known", vmId: "vm1" });
    const res = await report(base, "CN=vm-vm1", UBUNTU, ["orphan-a", "known", "orphan-b"]);
    expect(res.status).toBe(200);
    const events = await published();
    // The stops go out together, so their order is not fixed.
    const stops = events.flatMap((event) => (event.kind === "operation" ? [event.operation] : []));
    expect(stops).toHaveLength(events.length);
    expect(stops).toHaveLength(2);
    expect(stops).toEqual(
      expect.arrayContaining([
        { op: "replica.stop", replicaId: "orphan-a" },
        { op: "replica.stop", replicaId: "orphan-b" },
      ]),
    );
  });
});

// A ready VM may be the source of a move whose row already names the target (deploy/replica-move.ts): its report stops nothing.
test("a ready VM's boot report stops no replica, even one the panel records elsewhere", async () => {
  await withPanel("ready", async (base, _store, published) => {
    expect((await report(base, "CN=vm-vm1", UBUNTU, ["moving"])).status).toBe(200);
    expect(await published()).toEqual([]);
  });
});
