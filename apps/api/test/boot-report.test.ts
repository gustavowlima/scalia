import { expect, test } from "bun:test";
import { AGENT_BOOT_REPORT_PATH } from "@scalia/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { ExpectedOsDigest } from "@/agent/boot-report";
import { AgentHub } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { createIntermediateCa, createRootCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { makeServerLayer } from "@/server";
import { applyOsDigestReport } from "@/vms/state";

const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;

test("a mismatch drifts a ready VM, and a match brings it back; unknown digests move nothing", () => {
  expect(
    applyOsDigestReport({ current: "ready", reportedDigest: DIGEST_B, expectedDigest: DIGEST_A }),
  ).toEqual({ ok: true, value: "drift" });
  expect(
    applyOsDigestReport({ current: "drift", reportedDigest: DIGEST_A, expectedDigest: DIGEST_A }),
  ).toEqual({ ok: true, value: "ready" });
  expect(
    applyOsDigestReport({ current: "ready", reportedDigest: DIGEST_B, expectedDigest: null }),
  ).toEqual({ ok: true, value: "ready" });
  expect(
    applyOsDigestReport({
      current: "cordoned",
      reportedDigest: DIGEST_B,
      expectedDigest: DIGEST_A,
    }),
  ).toEqual({ ok: true, value: "cordoned" });
});

// The real server with the agent routes, one VM in the store, and the expected digest given by the test.
const withPanel = async (
  expected: string | null,
  run: (base: string, store: ReturnType<typeof createInMemoryStore>) => Promise<void>,
) => {
  const store = createInMemoryStore();
  await store.vms.put({
    id: "vm1",
    orgId: "org-1",
    name: "vm1",
    roles: ["worker"],
    state: "ready",
  });
  const root = await createRootCa("test root");
  const intermediate = await createIntermediateCa(root, "test intermediate");
  const hubLayer = AgentHub.layer;
  const expectedLayer = Layer.succeed(ExpectedOsDigest, {
    digestOf: () => Effect.succeed(expected),
    record: () => Effect.void,
  });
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
        expectedOsDigest: expectedLayer,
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

const report = (base: string, subject: string | undefined, osDigest: string) =>
  fetch(`${base}${AGENT_BOOT_REPORT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(subject === undefined ? {} : { "x-client-cert-subject": subject }),
    },
    body: JSON.stringify({
      osDigest,
      kvm: true,
      vtpm: true,
      cpus: 4,
      memoryMb: 8192,
      diskMb: 100000,
    }),
  });

test("the boot report route drifts the VM on a digest mismatch and records the state", async () => {
  await withPanel(DIGEST_A, async (base, store) => {
    const drifted = await report(base, "CN=vm-vm1", DIGEST_B);
    expect(drifted.status).toBe(200);
    expect(await drifted.json()).toEqual({ state: "drift" });
    expect((await store.vms.get("vm1"))?.state).toBe("drift");

    const back = await report(base, "CN=vm-vm1", DIGEST_A);
    expect(await back.json()).toEqual({ state: "ready" });
    expect((await store.vms.get("vm1"))?.state).toBe("ready");
  });
});

test("the boot report route refuses a call without a VM certificate, and an unknown VM", async () => {
  await withPanel(DIGEST_A, async (base) => {
    expect((await report(base, undefined, DIGEST_A)).status).toBe(401);
    expect((await report(base, "CN=vm-ghost", DIGEST_A)).status).toBe(404);
  });
});

test("with no recorded digest, a boot report leaves the VM's state alone", async () => {
  await withPanel(null, async (base, store) => {
    const response = await report(base, "CN=vm-vm1", DIGEST_B);
    expect(await response.json()).toEqual({ state: "ready" });
    expect((await store.vms.get("vm1"))?.state).toBe("ready");
  });
});

// Bug (assessed 2026-11-28, sc004 run): the boot report carries the hardware facts, but the panel never stored them, so the
// scheduler found no capacity on any VM ("no VM can host replica"). The report is the record of the VM's facts.
test("the boot report records the VM's hardware facts, so the scheduler can place replicas on it", async () => {
  await withPanel(DIGEST_A, async (base, store) => {
    const res = await report(base, "CN=vm-vm1", DIGEST_A);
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
