import { expect, test } from "bun:test";
import { AGENT_BOOT_REPORT_PATH } from "@scalia/contracts";
import { Layer, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { AgentHub } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { createIntermediateCa, createRootCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { makeServerLayer } from "@/server";

const UBUNTU = { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" };

// The real server with the agent routes, and one VM in the store in the given state.
const withPanel = async (
  state: "ready" | "registering",
  run: (base: string, store: ReturnType<typeof createInMemoryStore>) => Promise<void>,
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
    await run(`http://127.0.0.1:${server.address.port}`, store);
  } finally {
    await runtime.dispose();
  }
};

const report = (base: string, subject: string | undefined, os = UBUNTU) =>
  fetch(`${base}${AGENT_BOOT_REPORT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(subject === undefined ? {} : { "x-client-cert-subject": subject }),
    },
    body: JSON.stringify({ os, kvm: true, vtpm: true, cpus: 4, memoryMb: 8192, diskMb: 100000 }),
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
