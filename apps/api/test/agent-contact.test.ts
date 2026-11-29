import { expect, test } from "bun:test";
import { AGENT_BOOT_REPORT_PATH } from "@scalia/contracts";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { HttpServer } from "effect/http";
import { contactWhileOpen, recordContact } from "@/agent/contact";
import { AgentHub } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { createIntermediateCa, createRootCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { makeServerLayer } from "@/server";

const DIGEST = `sha256:${"a".repeat(64)}`;

const seedVm = async () => {
  const store = createInMemoryStore();
  await store.vms.put({
    id: "vm1",
    orgId: "org-1",
    name: "vm1",
    roles: ["worker"],
    state: "cordoned",
  });
  return store;
};

// @002-web @FR-033: the VM record carries the last contact; the state the operator set is not changed by it.
test("recording contact writes lastSeenAt and keeps the VM's state @002-web @FR-033", async () => {
  const store = await seedVm();
  const now = new Date("2026-11-28T12:00:00.000Z");
  await Effect.runPromise(recordContact(store, "vm1", now));
  const vm = await store.vms.get("vm1");
  expect(vm?.lastSeenAt).toBe("2026-11-28T12:00:00.000Z");
  expect(vm?.state).toBe("cordoned");
});

// The open sync stream records contact at once, so a VM that connects is not "not answering" for a whole interval.
test("an open sync link records contact at once @002-web @FR-033", async () => {
  const store = await seedVm();
  await Effect.runPromise(Stream.runDrain(contactWhileOpen(store, "vm1").pipe(Stream.take(1))));
  expect((await store.vms.get("vm1"))?.lastSeenAt).toEqual(expect.any(String));
});

// The boot report is contact too: one write records the digest outcome and the time together.
test("a boot report records contact with the VM's state @002-web @FR-033", async () => {
  const store = await seedVm();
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
    const response = await fetch(
      `http://127.0.0.1:${server.address.port}${AGENT_BOOT_REPORT_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-cert-subject": "CN=vm-vm1" },
        body: JSON.stringify({
          osDigest: DIGEST,
          kvm: true,
          vtpm: true,
          cpus: 4,
          memoryMb: 8192,
          diskMb: 1,
        }),
      },
    );
    expect(response.status).toBe(200);
    const vm = await store.vms.get("vm1");
    expect(vm?.lastSeenAt).toEqual(expect.any(String));
    expect(vm?.state).toBe("cordoned");
  } finally {
    await runtime.dispose();
  }
});
