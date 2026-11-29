// The domain and VM lifecycle procedures through the real handler layer (buildHandlers). The store is the in-memory
// one, the TXT resolver is a fake, and the agent sends go to a recording sender, so the tests can read the order of the
// calls the panel made. The rules themselves are tested in their own files; these tests pin the wiring and the answers.
import { expect, test } from "bun:test";
import type { VmOperation } from "@scalia/contracts";
import { Effect, Exit } from "effect";
import { Headers } from "effect/http";
import { storeFleet } from "@/agent/fleet";
import type { ProcedureTag } from "@/authz/procedures";
import { buildHandlers, defaultPorts, type Ports } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import type { VmOperationResult } from "@/vms/operations";

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seed = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_viewer",
    userId: "usr_viewer",
    scopeType: "org",
    scopeId: "org_acme",
    role: "viewer",
  });
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.services.put({
    id: "svc_web",
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
  });
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "ready",
  });
  await store.vms.put({
    id: "vm2",
    orgId: "org_acme",
    name: "b",
    roles: ["worker"],
    state: "ready",
  });
  return store;
};

// The TXT resolver fake: the records by name. An absent name is an empty answer, as the resolver gives.
const dnsWith = (records: Record<string, string[]>): Ports["dns"] => ({
  txt: (name) => Effect.succeed(records[name] ?? []),
});

// The VM fleet over the store, with the revocations and the agent sends written to one log, in call order.
const fleetWith = (
  store: Store,
  sendResult: (vmId: string, op: VmOperation) => VmOperationResult = () => ({ ok: true }),
) => {
  const log: string[] = [];
  const fleet = storeFleet({
    store,
    revoke: (vmId) => Effect.sync(() => void log.push(`revoke:${vmId}`)),
    send: (vmId, op) =>
      Effect.sync(() => {
        log.push(`send:${vmId}:${op.op}`);
        return sendResult(vmId, op);
      }),
  });
  return { log, fleet };
};

// Handlers over one store. Each call builds a new handler set, so a test can change the DNS between two calls.
const handlersOver = (
  store: Store,
  ports: {
    readonly dns?: Ports["dns"];
    readonly fleet?: Ports["fleet"];
    readonly issue?: Ports["issue"];
  } = {},
) => buildHandlers(store, { ...defaultPorts, authenticator, ...ports });

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (
  handlers: ReturnType<typeof buildHandlers>,
  token: string,
  tag: ProcedureTag,
  payload: unknown,
) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: `Bearer ${token}` }),
    }),
  );

const okValue = <A>(exit: Exit.Exit<unknown, unknown>): A => {
  if (!Exit.isSuccess(exit)) throw new Error(`expected success, got ${JSON.stringify(exit.cause)}`);
  return exit.value as A;
};

type Failure = {
  readonly _tag?: string;
  readonly cause?: string;
  readonly fix?: string;
  readonly field?: string;
};
const failureOf = (exit: Exit.Exit<unknown, unknown>): Failure | undefined =>
  Exit.isFailure(exit)
    ? (exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as Failure | undefined)
    : undefined;

type DomainReply = {
  readonly id: string;
  readonly host: string;
  readonly status: string;
  readonly expectedTxt: string;
};

const add = (handlers: ReturnType<typeof buildHandlers>, host: string, token = "tok-owner") =>
  callAs(handlers, token, "domain.add", {
    serviceId: "svc_web",
    host,
    idempotencyKey: `add-${host}`,
  });

const verify = (handlers: ReturnType<typeof buildHandlers>, host: string, serviceId = "svc_web") =>
  callAs(handlers, "tok-owner", "domain.verify", {
    serviceId,
    host,
    idempotencyKey: `verify-${host}`,
  });

test("domain.add stores a pending custom domain and returns the TXT record to create", async () => {
  const store = await seed();
  const handlers = handlersOver(store);
  const domain = okValue<DomainReply>(await add(handlers, "App.Example.com"));
  expect(domain.host).toBe("app.example.com");
  expect(domain.status).toBe("pending_verification");
  expect(domain.expectedTxt).toMatch(
    /^_scalia-verify\.app\.example\.com TXT scalia-verify=[0-9a-f]{64}$/,
  );
  expect((await store.domains.byHost("app.example.com"))?.id).toBe(domain.id);
});

test("domain.add refuses an IP literal with a ValidationError, and a host already on the platform with HostTaken", async () => {
  const handlers = handlersOver(await seed());
  expect(failureOf(await add(handlers, "10.0.0.1"))).toMatchObject({
    _tag: "ValidationError",
    field: "host",
  });
  okValue(await add(handlers, "taken.example.com"));
  expect(failureOf(await add(handlers, "taken.example.com"))?._tag).toBe("HostTaken");
});

test("a viewer cannot add a domain: the call is refused as Forbidden and nothing is stored", async () => {
  const store = await seed();
  const handlers = handlersOver(store);
  expect(failureOf(await add(handlers, "app.example.com", "tok-viewer"))?._tag).toBe("Forbidden");
  expect(await store.domains.byHost("app.example.com")).toBeUndefined();
});

test("domain.verify is NotVerified without the TXT record, and verified once DNS answers with it", async () => {
  const store = await seed();
  const added = okValue<DomainReply>(await add(handlersOver(store), "app.example.com"));
  expect(
    failureOf(await verify(handlersOver(store, { dns: dnsWith({}) }), "app.example.com"))?._tag,
  ).toBe("NotVerified");

  const [name, value] = added.expectedTxt.split(" TXT ") as [string, string];
  const dns = dnsWith({ [name]: ["unrelated", value] });
  const verified = okValue<DomainReply>(
    await verify(handlersOver(store, { dns }), "app.example.com"),
  );
  expect(verified.status).toBe("verified");
  // Idempotent: a verified domain answers without asking DNS again.
  const again = okValue<DomainReply>(
    await verify(handlersOver(store, { dns: dnsWith({}) }), "app.example.com"),
  );
  expect(again.status).toBe("verified");
});

test("domain.verify and domain.remove refuse a host that belongs to another service", async () => {
  const store = await seed();
  okValue(await add(handlersOver(store), "app.example.com"));
  const handlers = handlersOver(store);
  const elsewhere = await callAs(handlers, "tok-owner", "domain.verify", {
    serviceId: "svc_other",
    host: "app.example.com",
    idempotencyKey: "x",
  });
  expect(failureOf(elsewhere)?._tag).toBe("NotFound");
  const removed = await callAs(handlers, "tok-owner", "domain.remove", {
    serviceId: "svc_web",
    host: "app.example.com",
    idempotencyKey: "rm",
  });
  expect(okValue(removed)).toBeUndefined();
  expect(failureOf(await verify(handlers, "app.example.com"))?._tag).toBe("NotFound");
});

test("vm.cordon moves a ready VM to cordoned and returns the VM", async () => {
  const store = await seed();
  const { fleet, log } = fleetWith(store);
  const handlers = handlersOver(store, { fleet });
  const vm = okValue<{ id: string; state: string }>(
    await callAs(handlers, "tok-owner", "vm.cordon", { vmId: "vm1", idempotencyKey: "c1" }),
  );
  expect(vm).toMatchObject({ id: "vm1", state: "cordoned" });
  expect(log).toEqual([]);
});

// Bug uncordon-clears-drift (T073 audit, 2026-11-29): vm.uncordon accepted any state that may move to ready, so it cleared
// drift (an OS image that differs from the expected one) and unreachable without a word. It moves a cordoned VM only.
test("vm.uncordon moves a cordoned VM to ready, and refuses a VM in drift or unreachable, which keeps its state", async () => {
  const store = await seed();
  const handlers = handlersOver(store, { fleet: fleetWith(store).fleet });
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "cordoned",
  });
  const back = okValue<{ state: string }>(
    await callAs(handlers, "tok-owner", "vm.uncordon", { vmId: "vm1" }),
  );
  expect(back.state).toBe("ready");
  for (const state of ["drift", "unreachable"] as const) {
    await store.vms.put({ id: "vm2", orgId: "org_acme", name: "b", roles: ["worker"], state });
    const refused = failureOf(await callAs(handlers, "tok-owner", "vm.uncordon", { vmId: "vm2" }));
    expect(refused?._tag).toBe("Conflict");
    expect(refused?.cause).toContain(state);
    expect((await store.vms.get("vm2"))?.state).toBe(state);
  }
});

test("vm.decommission revokes the certificate, then erases the disk, then records the state", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "maintenance",
  });
  const { fleet, log } = fleetWith(store);
  const handlers = handlersOver(store, { fleet });
  const operation = okValue<{ kind: string; targetId: string }>(
    await callAs(handlers, "tok-owner", "vm.decommission", { vmId: "vm1", idempotencyKey: "d1" }),
  );
  expect(operation).toMatchObject({ kind: "decommission", targetId: "vm1" });
  expect(log).toEqual(["revoke:vm1", "send:vm1:disk.wipe"]);
  expect((await store.vms.get("vm1"))?.state).toBe("decommissioned");
});

test("vm.decommission keeps the VM's state when the agent refuses the wipe, and says why", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "maintenance",
  });
  const { fleet } = fleetWith(store, () => ({
    ok: false,
    cause: "the agent does not run disk.wipe yet",
    fix: "Add disk.wipe to the agent",
  }));
  const failure = failureOf(
    await callAs(handlersOver(store, { fleet }), "tok-owner", "vm.decommission", {
      vmId: "vm1",
      idempotencyKey: "d2",
    }),
  );
  expect(failure?._tag).toBe("Conflict");
  expect(failure?.cause).toContain("the state disk was not erased");
  expect((await store.vms.get("vm1"))?.state).toBe("maintenance");
});

test("vm.drain starts the replica on the target, then stops the source copy, and reports the drain", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "cordoned",
  });
  await store.replicas.put({
    id: "rep1",
    vmId: "vm1",
    imageDigest: `sha256:${"c".repeat(64)}`,
    desiredVersion: 3,
  });
  const { fleet, log } = fleetWith(store);
  const operation = okValue<{ kind: string; phase: string }>(
    await callAs(handlersOver(store, { fleet }), "tok-owner", "vm.drain", {
      vmId: "vm1",
      idempotencyKey: "dr1",
    }),
  );
  expect(operation).toMatchObject({ kind: "drain", phase: "done" });
  expect(log).toEqual(["send:vm2:replica.start", "send:vm1:replica.stop"]);
});

test("vm.drain with a replica that has no release recorded fails as Conflict and leaves the VM cordoned", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "cordoned",
  });
  await store.replicas.put({ id: "rep1", vmId: "vm1" });
  const { fleet, log } = fleetWith(store);
  const failure = failureOf(
    await callAs(handlersOver(store, { fleet }), "tok-owner", "vm.drain", {
      vmId: "vm1",
      idempotencyKey: "dr2",
    }),
  );
  expect(failure?._tag).toBe("Conflict");
  expect(failure?.cause).toContain("rep1 has no release recorded");
  expect((await store.vms.get("vm1"))?.state).toBe("cordoned");
  expect(log).toEqual([]);
});

test("vm.maintenance is a Conflict while replicas run on the VM, and returns the VM once it is empty", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm1",
    orgId: "org_acme",
    name: "a",
    roles: ["worker"],
    state: "draining",
  });
  await store.replicas.put({ id: "rep1", vmId: "vm1" });
  const handlers = handlersOver(store, { fleet: fleetWith(store).fleet });
  const busy = await callAs(handlers, "tok-owner", "vm.maintenance", {
    vmId: "vm1",
    idempotencyKey: "m1",
  });
  expect(failureOf(busy)?._tag).toBe("Conflict");
  await store.replicas.put({ id: "rep1", vmId: "vm2" });
  const idle = okValue<{ state: string }>(
    await callAs(handlers, "tok-owner", "vm.maintenance", { vmId: "vm1", idempotencyKey: "m2" }),
  );
  expect(idle.state).toBe("maintenance");
});

// Bug (assessed 2026-11-28, sc004 run): nothing started a domain's first certificate after it was verified: the issuance had no
// trigger, so a verified domain waited for a daily job that could run while the edges were down. The first verification starts the
// issuance once; a later verification of the same domain does not start it again.
test("the first verification of a domain starts its first issuance, once", async () => {
  const store = await seed();
  const added = okValue<DomainReply>(await add(handlersOver(store), "app.example.com"));
  const [name, value] = added.expectedTxt.split(" TXT ") as [string, string];
  const issued: string[] = [];
  const issue = (host: string) =>
    Effect.sync(() => {
      issued.push(host);
    });
  const dns = dnsWith({ [name]: [value] });
  okValue(await verify(handlersOver(store, { dns, issue }), "app.example.com"));
  okValue(await verify(handlersOver(store, { dns, issue }), "app.example.com"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(issued).toEqual(["app.example.com"]);
});
