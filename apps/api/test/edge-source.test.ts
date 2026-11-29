import { expect, test } from "bun:test";
import type { SyncEvent } from "@scalia/contracts";
import { AgentOperation, Conflict, EDGE_CERT_DIR } from "@scalia/contracts";
import type { DeliveryBundle } from "@scalia/delivery";
import { Effect, Fiber, Layer, Schema } from "effect";
import { AgentHub } from "@/agent/hub";
import type { KeyBytes } from "@/crypto/envelope";
import { AcmeAccountMemoryLive, ensureAccountKey } from "@/domains/acme-account";
import { renewWithAccount } from "@/domains/acme-account-renewal";
import {
  certificateFilesOf,
  EdgeStore,
  type EdgeVm,
  edgeRenewalPorts,
  type HostTarget,
  planEdges,
} from "@/domains/edge-routes";
import { PanelStoreDomainStoreLive } from "@/domains/panel-store-domains";
import { createInMemoryStore, type DomainRecord } from "@/rpc/store";
import { fakeGateway, selfSignedPem, vmDeliveryKey } from "./support/acme-fakes";
import { answerEdges, type EdgeVerdict, fakeEdgeStore } from "./support/edge-fakes";

const DIRECTORY = "https://acme.example.test/directory";
const HOST = "shop.example.test";
const ORG = "org-1";
const kekOf = (fill: number): KeyBytes => new Uint8Array(32).fill(fill) as KeyBytes;

const fresh = (id: string, deliveryPublicKey: string | null = null): EdgeVm => ({
  id,
  name: `${id}-name`,
  roles: ["edge"],
  state: "ready",
  lastSeenAt: Date.now(),
  deliveryPublicKey,
});
const stale = (id: string): EdgeVm => ({
  ...fresh(id),
  name: `${id}-name`,
  lastSeenAt: Date.now() - 5 * 60_000,
});

const shopTarget = (ips: ReadonlyArray<string>): HostTarget => ({
  host: HOST,
  serviceId: "svc-shop",
  port: 8080,
  health: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
  ips,
});

const worldWith = (
  vms: ReadonlyArray<EdgeVm>,
  targets: ReadonlyArray<HostTarget>,
  certificates: ReadonlyArray<string> = [],
) =>
  fakeEdgeStore({
    orgOf: { [HOST]: ORG },
    vms: { [ORG]: vms },
    targets: { [ORG]: targets },
    certificates: { [ORG]: certificates },
  });

// The refusal of a plan, or undefined when the plan succeeds (Effect.result keeps both sides as a value).
const runPlan = (store: ReturnType<typeof fakeEdgeStore>) =>
  Effect.runPromise(Effect.result(planEdges(HOST)).pipe(Effect.provideService(EdgeStore, store)));

const refusalOf = (result: Awaited<ReturnType<typeof runPlan>>) =>
  result._tag === "Failure" ? result.failure : undefined;

test("an organization with one edge VM and one replica routes the host to the replica address", async () => {
  const store = worldWith([fresh("edge-a")], [shopTarget(["10.96.0.2"])]);
  const plan = await Effect.runPromise(
    planEdges(HOST).pipe(Effect.provideService(EdgeStore, store)),
  );
  expect(plan.edges.map((edge) => edge.id)).toEqual(["edge-a"]);
  expect(plan.routes).toHaveLength(1);
  expect(plan.routes[0]?.host).toBe(HOST);
  expect(plan.routes[0]?.upstreams).toEqual([{ ip: "10.96.0.2", port: 8080 }]);
});

test("an organization with no edge VM is refused, and the cause says there is no edge", async () => {
  const worker: EdgeVm = { ...fresh("worker-1"), roles: ["worker"] };
  const refusal = refusalOf(await runPlan(worldWith([worker], [shopTarget(["10.96.0.2"])])));
  expect(refusal).toBeInstanceOf(Conflict);
  expect(refusal?.cause).toContain("no edge VM in the ready state");
  expect(refusal?.fix).toContain("edge role");
});

test("a stale edge VM is left out, and when it is the only edge the refusal names it", async () => {
  const refusal = refusalOf(
    await runPlan(worldWith([stale("edge-old")], [shopTarget(["10.96.0.2"])])),
  );
  expect(refusal?.cause).toContain("edge-old-name");
  expect(refusal?.cause).toContain("edge-old");
  expect(refusal?.fix).toContain("Start the edge VMs");
});

test("with one fresh and one stale edge, the plan asks only the fresh one", async () => {
  const store = worldWith([fresh("edge-a"), stale("edge-b")], [shopTarget(["10.96.0.2"])]);
  const plan = await Effect.runPromise(
    planEdges(HOST).pipe(Effect.provideService(EdgeStore, store)),
  );
  expect(plan.edges.map((edge) => edge.id)).toEqual(["edge-a"]);
});

test("a service with no replica address is refused, and the cause names the service", async () => {
  const refusal = refusalOf(await runPlan(worldWith([fresh("edge-a")], [shopTarget([])])));
  expect(refusal?.cause).toContain("no replica of service svc-shop has an address");
  expect(refusal?.fix).toContain("Place a replica");
});

test("a renewal end to end against the ACME fake and the agent fake succeeds and records the expiry", async () => {
  const store = createInMemoryStore();
  const domain: DomainRecord = {
    id: "dom-1",
    serviceId: "svc-shop",
    host: HOST,
    kind: "custom",
    status: "active",
    verificationToken: "t".repeat(64),
    expectedTxt: `_scalia-verify.${HOST} TXT scalia-verify=${"t".repeat(64)}`,
  };
  await store.domains.insert(domain);
  const delivery = await vmDeliveryKey();
  const edgeStore = worldWith(
    [fresh("edge-a", delivery.publicKey), fresh("edge-b", delivery.publicKey)],
    [shopTarget(["10.96.0.2"])],
  );
  const asked: Array<SyncEvent["event"]> = [];
  const installed: string[] = [];
  const shape = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
    tokenFor: () => "T".repeat(43),
  }).shape;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const edges = edgeRenewalPorts(HOST, { store: edgeStore, hub });
        yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(9) });
        const renewal = renewWithAccount({
          directoryUrl: DIRECTORY,
          kek: kekOf(9),
          gateway: () => Effect.succeed(shape),
          ...edges,
          install: (edgeId) => Effect.sync(() => void installed.push(edgeId)),
        })({ id: "cert-1", hostname: HOST, expiresAt: new Date(0) });
        const fiber = yield* Effect.forkScoped(renewal);
        yield* Effect.forkScoped(
          answerEdges(hub, { "edge-a": { ok: true }, "edge-b": { ok: true } }, asked),
        );
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(Layer.merge(AgentHub.layer, layers))),
  );
  expect((await store.domains.byHost(HOST))?.status).toBe("active");
  expect((await store.domains.byHost(HOST))?.certExpiresAt).toBeTruthy();
  expect([...installed].sort()).toEqual(["edge-a", "edge-b"]);
  const config = JSON.stringify(asked);
  expect(config).toContain(HOST);
  expect(config).toContain("10.96.0.2:8080");
});

test("a renewal with one of two edges not confirming fails and sets renewal_failed", async () => {
  const store = createInMemoryStore();
  await store.domains.insert({
    id: "dom-1",
    serviceId: "svc-shop",
    host: HOST,
    kind: "custom",
    status: "active",
    verificationToken: "t".repeat(64),
    expectedTxt: `_scalia-verify.${HOST} TXT scalia-verify=${"t".repeat(64)}`,
  });
  const delivery = await vmDeliveryKey();
  const edgeStore = worldWith(
    [fresh("edge-a", delivery.publicKey), fresh("edge-b", delivery.publicKey)],
    [shopTarget(["10.96.0.2"])],
  );
  const shape = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
    tokenFor: () => "T".repeat(43),
  }).shape;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const edges = edgeRenewalPorts(HOST, { store: edgeStore, hub });
        yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(10) });
        const renewal = renewWithAccount({
          directoryUrl: DIRECTORY,
          kek: kekOf(10),
          gateway: () => Effect.succeed(shape),
          ...edges,
          install: () => Effect.void,
        })({ id: "cert-1", hostname: HOST, expiresAt: new Date(0) });
        const fiber = yield* Effect.forkScoped(Effect.flip(renewal));
        yield* Effect.forkScoped(
          answerEdges(
            hub,
            { "edge-a": { ok: true }, "edge-b": { ok: false, cause: "caddy refused the config" } },
            [],
          ),
        );
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(Layer.merge(AgentHub.layer, layers))),
  );
  expect(failure.cause).toContain("edge-b");
  expect(failure.cause).not.toContain("edge-a");
  expect((await store.domains.byHost(HOST))?.status).toBe("renewal_failed");
});

// The operations an edge was asked, in order. Events that are not operations are not asked of the agent.
const operationsOf = (asked: ReadonlyArray<SyncEvent["event"]>) =>
  asked.flatMap((event) => (event.kind === "operation" ? [event.operation] : []));

// A renewal of HOST through the real edge ports, one fresh edge with a delivery key, against the ACME fake and the agent
// fake with the given verdicts. Returns how the renewal ended, the status of the domain row, and what the edge was asked.
const renewalThrough = async (
  verdicts: Readonly<Record<string, EdgeVerdict>>,
  kekFill: number,
  stored: ReadonlyArray<string> = [],
) => {
  const store = createInMemoryStore();
  await store.domains.insert({
    id: "dom-1",
    serviceId: "svc-shop",
    host: HOST,
    kind: "custom",
    status: "active",
    verificationToken: "t".repeat(64),
    expectedTxt: `_scalia-verify.${HOST} TXT scalia-verify=${"t".repeat(64)}`,
  });
  const delivery = await vmDeliveryKey();
  const edgeStore = worldWith(
    [fresh("edge-a", delivery.publicKey)],
    [shopTarget(["10.96.0.2"])],
    stored,
  );
  const shape = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
    tokenFor: () => "T".repeat(43),
  }).shape;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  const asked: Array<SyncEvent["event"]> = [];
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const edges = edgeRenewalPorts(HOST, { store: edgeStore, hub });
        yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(kekFill) });
        const renewal = renewWithAccount({
          directoryUrl: DIRECTORY,
          kek: kekOf(kekFill),
          gateway: () => Effect.succeed(shape),
          ...edges,
        })({ id: "cert-1", hostname: HOST, expiresAt: new Date(0) });
        const fiber = yield* Effect.forkScoped(Effect.result(renewal));
        yield* Effect.forkScoped(answerEdges(hub, verdicts, asked));
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(Layer.merge(AgentHub.layer, layers))),
  );
  return {
    result,
    status: (await store.domains.byHost(HOST))?.status,
    asked: operationsOf(asked),
  };
};

test("a renewal of a domain with one edge asks certificate.install, then caddy.reload with the pair", async () => {
  const before = Date.now();
  const run = await renewalThrough({ "edge-a": { ok: true } }, 11);
  const after = Date.now();
  expect(run.result._tag).toBe("Success");
  expect(run.status).toBe("active");
  // The publish and the withdraw of the challenge come first; the install and its reload are the last two.
  const [install, reload] = run.asked.slice(-2);
  if (install?.op !== "certificate.install")
    throw new Error("the first operation after the challenge must be certificate.install");
  expect(install.host).toBe(HOST);
  // The version is the issuance clock (acmeRenewal), so it is read between the two instants of the run.
  expect(install.version >= before && install.version <= after).toBe(true);
  if (reload?.op !== "caddy.reload")
    throw new Error("the last operation of the install must be caddy.reload");
  expect(reload.config).toMatchObject({
    apps: {
      tls: {
        certificates: {
          load_files: [
            {
              certificate: `${EDGE_CERT_DIR}/shop.example.test.crt`,
              key: `${EDGE_CERT_DIR}/shop.example.test.key`,
            },
          ],
        },
      },
    },
  });
  // No key bytes reach the agent in the bundle or in the reload's config.
  expect(JSON.stringify(run.asked)).not.toContain("PRIVATE KEY");
});

test("an agent refusal of certificate.install fails the renewal with the agent's cause, and sets renewal_failed", async () => {
  const cause =
    "the bundle does not carry tls-cert:shop.example.test and tls-key:shop.example.test at version 1";
  const run = await renewalThrough(
    { "edge-a": { ok: true, refuse: { "certificate.install": cause } } },
    12,
  );
  if (run.result._tag !== "Failure") throw new Error("the renewal must fail");
  expect(run.result.failure.cause).toContain("edge-a");
  expect(run.result.failure.cause).toContain(cause);
  expect(run.result.failure.fix).toContain("renew again");
  expect(run.status).toBe("renewal_failed");
  // The refused install is the last thing the edge was asked: no caddy.reload follows it.
  expect(run.asked.at(-1)?.op).toBe("certificate.install");
});

test("a direct install whose caddy.reload is refused names the reload; the config loads the pair and no key", async () => {
  const delivery = await vmDeliveryKey();
  const edgeStore = worldWith([fresh("edge-a", delivery.publicKey)], [shopTarget(["10.96.0.2"])]);
  // The bundle is opaque to this fake agent; the install only forwards it.
  const bundle: DeliveryBundle = {
    v: 1,
    ephemeralPublicKey: "ZXBoZW1lcmFs",
    items: [{ ciphertext: "Y2lwaGVy", nonce: "bm9uY2U=" }],
  };
  const asked: Array<SyncEvent["event"]> = [];
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const edges = edgeRenewalPorts(HOST, { store: edgeStore, hub });
        const fiber = yield* Effect.forkScoped(
          Effect.result(edges.install("edge-a", bundle, { host: HOST, version: 5 })),
        );
        yield* Effect.forkScoped(
          answerEdges(
            hub,
            { "edge-a": { ok: true, refuse: { "caddy.reload": "caddy refused the config" } } },
            asked,
          ),
        );
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(AgentHub.layer)),
  );
  if (result._tag !== "Failure") throw new Error("the install must be refused");
  expect(result.failure).toBeInstanceOf(Conflict);
  expect(result.failure.cause).toContain("caddy reload of shop.example.test");
  expect(result.failure.cause).toContain("caddy refused the config");
  const operations = operationsOf(asked);
  expect(operations.map((operation) => operation.op)).toEqual([
    "certificate.install",
    "caddy.reload",
  ]);
  const install = operations[0];
  expect(install).toEqual({ op: "certificate.install", host: HOST, version: 5, bundle });
});

test("every operation the edge is sent decodes with the contract's AgentOperation schema", async () => {
  const run = await renewalThrough({ "edge-a": { ok: true } }, 13);
  expect(run.asked.map((operation) => operation.op)).toEqual([
    "caddy.reload",
    "caddy.reload",
    "certificate.install",
    "caddy.reload",
  ]);
  // The round trip: what the panel sends is what the agent decodes, with no field added or lost.
  for (const operation of run.asked)
    expect(Schema.decodeUnknownSync(AgentOperation)(operation)).toEqual(operation);
});

// Two more hosts of the same organization: an exact host with a stored pair, and a platform wildcard with one.
const OTHER = "api.example.test";
const WILDCARD = "*.apps.example.test";

// The load_files of a reload's config. The config is Record<string, unknown> on the wire; these tests read the one path that
// buildCaddyConfig writes for the certificates.
const loadFilesOf = (config: Record<string, unknown>) =>
  (config.apps as { tls?: { certificates: { load_files: unknown } } }).tls?.certificates.load_files;

// The load_files entry of a host, at the paths the agent writes its pair to (certificate-install.ts).
const pairOf = (host: string) => {
  const { certificateFile, keyFile } = certificateFilesOf(host);
  return { certificate: certificateFile, key: keyFile };
};

// The config of each caddy.reload the edge was asked, in order (the challenge's publish and withdraw, then the install's).
const reloadsOf = (operations: ReadonlyArray<typeof AgentOperation.Type>) =>
  operations.flatMap((operation) => (operation.op === "caddy.reload" ? [operation.config] : []));

test("an organization with two certificate hosts on one edge: a renewal of one loads both pairs in every reload", async () => {
  const run = await renewalThrough({ "edge-a": { ok: true } }, 14, [HOST, OTHER]);
  expect(run.result._tag).toBe("Success");
  const reloads = reloadsOf(run.asked);
  expect(reloads).toHaveLength(3);
  // The pairs are in host order: api.example.test before shop.example.test.
  for (const config of reloads) expect(loadFilesOf(config)).toEqual([pairOf(OTHER), pairOf(HOST)]);
});

test("a first install of a new host loads the existing hosts' pairs with its own, and the challenge leaves its pair out", async () => {
  // HOST has no stored pair yet: the edge does not hold its files until the install writes them.
  const run = await renewalThrough({ "edge-a": { ok: true } }, 15, [OTHER]);
  expect(run.result._tag).toBe("Success");
  const [publish, withdraw, install] = reloadsOf(run.asked);
  if (publish === undefined || withdraw === undefined || install === undefined)
    throw new Error("the challenge and the install must each reload the edge");
  expect(loadFilesOf(publish)).toEqual([pairOf(OTHER)]);
  expect(loadFilesOf(withdraw)).toEqual([pairOf(OTHER)]);
  expect(loadFilesOf(install)).toEqual([pairOf(OTHER), pairOf(HOST)]);
});

test("a renewed host whose pair the agent does not have fails with the named pair, and no reload follows the refusal", async () => {
  const cause = `the bundle does not carry tls-cert:${HOST} and tls-key:${HOST} at version 1`;
  const run = await renewalThrough(
    { "edge-a": { ok: true, refuse: { "certificate.install": cause } } },
    16,
    [OTHER],
  );
  if (run.result._tag !== "Failure") throw new Error("the renewal must fail");
  expect(run.result.failure.cause).toContain("certificate install of shop.example.test");
  expect(run.result.failure.cause).toContain(cause);
  expect(run.result.failure.fix).toContain("renew again");
  expect(run.status).toBe("renewal_failed");
  expect(run.asked.at(-1)?.op).toBe("certificate.install");
});

test("a wildcard pair among the stored ones is named with wildcard_, and no operation carries key material", async () => {
  const run = await renewalThrough({ "edge-a": { ok: true } }, 17, [WILDCARD, OTHER]);
  expect(run.result._tag).toBe("Success");
  const install = reloadsOf(run.asked).at(-1);
  if (install === undefined) throw new Error("the install must reload the edge");
  expect(loadFilesOf(install)).toEqual([
    {
      certificate: `${EDGE_CERT_DIR}/wildcard_.apps.example.test.crt`,
      key: `${EDGE_CERT_DIR}/wildcard_.apps.example.test.key`,
    },
    pairOf(OTHER),
    pairOf(HOST),
  ]);
  expect(JSON.stringify(run.asked)).not.toContain("PRIVATE KEY");
});
