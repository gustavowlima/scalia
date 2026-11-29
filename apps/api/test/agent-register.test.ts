import { expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { AGENT_REGISTER_PATH } from "@scalia/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { VmDeliveryKey } from "@/agent/delivery-key";
import { AgentHub } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { createIntermediateCa, createRootCa, loadIntermediateCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { makeServerLayer } from "@/server";
import { createRegistrationToken } from "@/vms/registration";

// A P-256 public key as the VM would send it: SubjectPublicKeyInfo PEM.
const publicKeyPem = async (): Promise<string> => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const der = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const body = Buffer.from(der)
    .toString("base64")
    .match(/.{1,64}/g)
    ?.join("\n");
  return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----\n`;
};

const now = Date.now();

const registrationBody = async (token: string, csrPublicKeyPem?: string) => ({
  token,
  csrPublicKeyPem: csrPublicKeyPem ?? (await publicKeyPem()),
  os: { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" },
  hardware: { kvm: true, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 100_000 },
  deliveryPublicKey: `${"A".repeat(87)}=`,
  wireguardPublicKey: `${"B".repeat(43)}=`,
});

// Runs the real server with the agent routes mounted, against an in-memory store and a CA made for the test.
const withPanel = async (
  store: ReturnType<typeof createInMemoryStore>,
  run: (base: string, ca: Awaited<ReturnType<typeof createIntermediateCa>>) => Promise<void>,
  deliveryKey?: Layer.Layer<VmDeliveryKey>,
  onEdgeRegistered?: () => Effect.Effect<void>,
) => {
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
        deliveryKey,
        onEdgeRegistered,
      },
    }),
  );
  try {
    const server = await runtime.runPromise(HttpServer.HttpServer);
    if (server.address._tag === "UnixPathAddress") throw new Error("expected a TCP listener");
    await run(`http://127.0.0.1:${server.address.port}`, intermediate);
  } finally {
    await runtime.dispose();
  }
};

const seedToken = async (store: ReturnType<typeof createInMemoryStore>) => {
  const created = createRegistrationToken({
    orgId: "org-1",
    roles: ["worker"],
    expiresAt: now + 3_600_000,
    now,
  });
  if (!created.ok) throw new Error(created.cause);
  await store.registrationTokens.insert(created.value.record);
  return created.value.token;
};

const post = (base: string, body: unknown) =>
  fetch(`${base}${AGENT_REGISTER_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("a valid token and CSR key register a VM and receive its certificate", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  await withPanel(store, async (base, intermediate) => {
    const response = await post(base, await registrationBody(token));
    expect(response.status).toBe(200);
    const reply = (await response.json()) as {
      certificatePem: string;
      vmId: string;
      panelVersion: string;
    };
    expect(reply.panelVersion).toBe("9.9.9");
    expect(reply.vmId).toMatch(/^[0-9a-f-]{36}$/);

    const certificate = new X509Certificate(reply.certificatePem);
    expect(certificate.subject).toContain(`CN=vm-${reply.vmId}`);
    expect(certificate.checkIssued(new X509Certificate(intermediate.cert.toString("pem")))).toBe(
      true,
    );

    const vm = await store.vms.get(reply.vmId);
    expect(vm?.state).toBe("registering");
    expect(vm?.orgId).toBe("org-1");
    expect(vm?.roles).toEqual(["worker"]);
  });
});

test("a registration token works once, and a second use is refused without echoing the token", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  await withPanel(store, async (base) => {
    expect((await post(base, await registrationBody(token))).status).toBe(200);
    const again = await post(base, await registrationBody(token));
    expect(again.status).toBe(401);
    expect(await again.text()).not.toContain(token);
  });
});

test("a token past its expiry is refused, even when its record is stored", async () => {
  const store = createInMemoryStore();
  const created = createRegistrationToken({
    orgId: "org-1",
    roles: ["worker"],
    expiresAt: now + 3_600_000,
    now,
  });
  if (!created.ok) throw new Error(created.cause);
  await store.registrationTokens.insert({ ...created.value.record, expiresAt: now - 1 });
  await withPanel(store, async (base) => {
    expect((await post(base, await registrationBody("f".repeat(64)))).status).toBe(401);
    expect((await post(base, await registrationBody(created.value.token))).status).toBe(401);
  });
});

test("a body that is not the registration contract is refused with 400 and a fix", async () => {
  const store = createInMemoryStore();
  await withPanel(store, async (base) => {
    const response = await post(base, { token: "x" });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { cause: string; fix: string };
    expect(body.fix.length).toBeGreaterThan(0);
  });
});

test("a CSR key that is not P-256 is refused and the token stays usable", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  await withPanel(store, async (base) => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
      "sign",
      "verify",
    ]);
    const der = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(der).toString("base64")}\n-----END PUBLIC KEY-----\n`;
    expect((await post(base, await registrationBody(token, pem))).status).toBe(400);
    expect((await post(base, await registrationBody(token))).status).toBe(200);
  });
});

// spec os-agnostic-hosts (FR-001): the host's operating system is recorded on the VM, for display; nothing is compared.
test("a registration records the host's operating system on its VM record", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  await withPanel(store, async (base) => {
    const response = await post(base, await registrationBody(token));
    expect(response.status).toBe(200);
    const reply = (await response.json()) as { vmId: string };
    expect((await store.vms.get(reply.vmId))?.os).toEqual({
      id: "ubuntu",
      version: "24.04",
      kernel: "6.8.0-48-generic",
    });
  });
});

test("a registration records the delivery key the VM sent on its VM record", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  const recorded: Array<readonly [string, string]> = [];
  const recorder = Layer.succeed(VmDeliveryKey, {
    record: (vmId, key) =>
      Effect.sync(() => {
        recorded.push([vmId, key]);
      }),
  });
  await withPanel(
    store,
    async (base) => {
      const body = await registrationBody(token);
      const response = await post(base, body);
      expect(response.status).toBe(200);
      const reply = (await response.json()) as { vmId: string };
      expect(recorded).toEqual([[reply.vmId, body.deliveryPublicKey]]);
    },
    recorder,
  );
});

test("a registration without a delivery key is refused before anything is recorded, and the token stays usable", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  const recorded: Array<string> = [];
  const recorder = Layer.succeed(VmDeliveryKey, {
    record: (vmId) =>
      Effect.sync(() => {
        recorded.push(vmId);
      }),
  });
  await withPanel(
    store,
    async (base) => {
      const { deliveryPublicKey: _omitted, ...body } = await registrationBody(token);
      const refused = await post(base, body);
      expect(refused.status).toBe(400);
      const reason = (await refused.json()) as { cause: string; fix: string };
      expect(reason.cause).toContain("registration body");
      expect(recorded).toEqual([]);
      expect(await store.vms.list()).toEqual([]);
      expect((await post(base, await registrationBody(token))).status).toBe(200);
    },
    recorder,
  );
});

test("loadIntermediateCa reads a PEM certificate and PKCS#8 key the panel was given", async () => {
  // The CA keys of createIntermediateCa are not extractable, so this test makes an extractable pair of its own.
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "03",
    name: "CN=loaded test intermediate",
    notBefore: new Date(),
    notAfter: new Date(Date.now() + 86_400_000),
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true)],
  });
  const keyPem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(
    await crypto.subtle.exportKey("pkcs8", keys.privateKey),
  ).toString("base64")}\n-----END PRIVATE KEY-----\n`;
  const loaded = await loadIntermediateCa(cert.toString("pem"), keyPem);
  expect(loaded.cert.subject).toBe(cert.subject);
  await expect(loadIntermediateCa(cert.toString("pem"), "not a key")).rejects.toThrow();
});

// Bug (assessed 2026-11-28, sc004 run): a VM's /22 replica block (vm.replica_block) was never recorded, so the placement of any
// replica on a registered VM was refused ("has no replica block"). Each registered VM takes the next free block, so two VMs
// never share an address block.
test("each VM registered takes its own free /22 replica block", async () => {
  const store = createInMemoryStore();
  const first = await seedToken(store);
  const second = await seedToken(store);
  await withPanel(store, async (base) => {
    const a = (await (await post(base, await registrationBody(first))).json()) as { vmId: string };
    const b = (await (await post(base, await registrationBody(second))).json()) as { vmId: string };
    expect((await store.vms.get(a.vmId))?.replicaBlock).toBe("0");
    expect((await store.vms.get(b.vmId))?.replicaBlock).toBe("1");
  });
});

// FR-008 (spec vm-firewall-ruleset): each VM registered gets its own WireGuard address in 10.200.0.0/16, so an edge VM is
// reached at an address no other VM holds, and the ruleset of every VM names the same edges.
test("each VM registered takes its own WireGuard address in the VM range", async () => {
  const store = createInMemoryStore();
  const first = await seedToken(store);
  const second = await seedToken(store);
  await withPanel(store, async (base) => {
    const a = (await (await post(base, await registrationBody(first))).json()) as { vmId: string };
    const b = (await (await post(base, await registrationBody(second))).json()) as { vmId: string };
    expect((await store.vms.get(a.vmId))?.wgIp).toBe("10.200.0.1");
    expect((await store.vms.get(b.vmId))?.wgIp).toBe("10.200.0.2");
  });
});

// FR-004 (spec vm-firewall-ruleset): an edge that registers triggers the re-send of the rulesets that name the edges; a worker
// does not.
test("an edge VM registration calls the edge hook once, and a worker registration does not", async () => {
  const store = createInMemoryStore();
  const edgeToken = createRegistrationToken({
    orgId: "org-1",
    roles: ["edge"],
    expiresAt: now + 3_600_000,
    now,
  });
  if (!edgeToken.ok) throw new Error(edgeToken.cause);
  await store.registrationTokens.insert(edgeToken.value.record);
  const workerToken = await seedToken(store);
  let calls = 0;
  await withPanel(
    store,
    async (base) => {
      expect((await post(base, await registrationBody(workerToken))).status).toBe(200);
      expect(calls).toBe(0);
      expect((await post(base, await registrationBody(edgeToken.value.token))).status).toBe(200);
      expect(calls).toBe(1);
    },
    undefined,
    () =>
      Effect.sync(() => {
        calls += 1;
      }),
  );
});

// T073 (audit, 2026-11-29): the host facts sent at registration were dropped until the first boot report; they are stored.
test("a registration stores the host facts the VM sent", async () => {
  const store = createInMemoryStore();
  const token = await seedToken(store);
  await withPanel(store, async (base) => {
    const reply = (await (await post(base, await registrationBody(token))).json()) as {
      vmId: string;
    };
    expect((await store.vms.get(reply.vmId))?.capabilities).toEqual({
      kvm: true,
      vtpm: false,
      cpus: 4,
      memoryMb: 8192,
      diskMb: 100_000,
    });
  });
});

// spec vm-reenroll: a token bound to an existing VM signs a new certificate for that VM and creates none.
const seedBoundToken = async (
  store: ReturnType<typeof createInMemoryStore>,
  vmId: string,
  orgId = "org-1",
) => {
  const created = createRegistrationToken({
    orgId,
    roles: ["worker"],
    expiresAt: now + 3_600_000,
    now,
    vmId,
  });
  if (!created.ok) throw new Error(created.cause);
  await store.registrationTokens.insert(created.value.record);
  return created.value.token;
};

const existingVm = {
  id: "11111111-2222-4333-8444-555555555555",
  orgId: "org-1",
  name: "vm-app-01",
  roles: ["worker"],
  state: "unreachable",
  replicaBlock: "7",
  wgIp: "10.200.0.9",
  wgPublicKey: `${"C".repeat(43)}=`,
} as const;

test("a token bound to a VM re-enrolls it: a new certificate for the same id, and the VM keeps its name, block and address", async () => {
  const store = createInMemoryStore();
  await store.vms.put(existingVm);
  const token = await seedBoundToken(store, existingVm.id);
  await withPanel(store, async (base) => {
    const response = await post(base, await registrationBody(token));
    expect(response.status).toBe(200);
    const reply = (await response.json()) as { certificatePem: string; vmId: string };
    expect(reply.vmId).toBe(existingVm.id);
    expect(new X509Certificate(reply.certificatePem).subject).toContain(`CN=vm-${existingVm.id}`);
    expect((await store.vms.list()).length).toBe(1);
    const vm = await store.vms.get(existingVm.id);
    expect(vm).toMatchObject({
      name: "vm-app-01",
      replicaBlock: "7",
      wgIp: "10.200.0.9",
      roles: ["worker"],
      state: "unreachable",
      // The key the VM sent now (it may be new after a reinstall).
      wgPublicKey: `${"B".repeat(43)}=`,
    });
  });
});

test("a bound token for a VM of another organization, a decommissioned VM or no VM is refused, and stays usable", async () => {
  for (const [vm, tokenOrg] of [
    [{ ...existingVm, orgId: "org-2" }, "org-1"],
    [{ ...existingVm, state: "decommissioned" }, "org-1"],
    [undefined, "org-1"],
  ] as const) {
    const store = createInMemoryStore();
    if (vm !== undefined) await store.vms.put(vm);
    const token = await seedBoundToken(store, existingVm.id, tokenOrg);
    await withPanel(store, async (base) => {
      const refused = await post(base, await registrationBody(token));
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { fix: string }).fix.length).toBeGreaterThan(0);
      // Not claimed: the same token is refused for the same reason, not as used.
      expect((await post(base, await registrationBody(token))).status).toBe(409);
    });
  }
});

// Bug vm-address-race: the held blocks and addresses were read, a free one picked, and the VM inserted in separate steps, so two
// registrations in the same instant got the same ones. The pick and the insert are one step of the store now.
test("two registrations at the same instant get different addresses and blocks", async () => {
  const store = createInMemoryStore();
  const [first, second] = [await seedToken(store), await seedToken(store)];
  // Both registrations read the held blocks before either inserts: the read waits until the second one arrives (or 2 s).
  let arrived = 0;
  let release = () => {};
  const bothRead = new Promise<void>((resolve) => {
    release = resolve;
    setTimeout(resolve, 2000);
  });
  const racing = {
    ...store,
    vms: {
      ...store.vms,
      replicaBlocks: async () => {
        const held = await store.vms.replicaBlocks();
        arrived += 1;
        if (arrived >= 2) release();
        await bothRead;
        return held;
      },
    },
  };
  await withPanel(racing as typeof store, async (base) => {
    const replies = await Promise.all([
      post(base, await registrationBody(first)),
      post(base, await registrationBody(second)),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    const ids = await Promise.all(
      replies.map(async (reply) => ((await reply.json()) as { vmId: string }).vmId),
    );
    const vms = await Promise.all(ids.map((id) => store.vms.get(id)));
    expect(vms[0]?.wgIp).not.toBe(vms[1]?.wgIp);
    expect(vms[0]?.replicaBlock).not.toBe(vms[1]?.replicaBlock);
  });
});
