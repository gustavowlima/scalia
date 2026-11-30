// The replica create path (deploy/replica-start.ts) against scalia_test: placement, the address row, the unit, the sends to a
// fake agent hub, idempotency, and the edge source reading the address back. Runs only when a test database is configured, and
// refuses any database whose name does not end in _test.
import { expect, test } from "bun:test";
import {
  AddressSetsEvent,
  type AgentOperation,
  AgentOperationEvent,
  renderReplicaUnit,
} from "@scalia/contracts";
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { storeFleet } from "@/agent/fleet";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import type { ReplicaDriver } from "@/deploy/driver";
import { firewallRowsPostgres } from "@/deploy/firewall-rows";
import { plan } from "@/deploy/plan";
import { drainableReplicas, moveReplicaProgram } from "@/deploy/replica-move";
import { replicaRowsPostgres } from "@/deploy/replica-rows";
import { noReplicaSecrets, ReplicaSecrets } from "@/deploy/replica-secrets";
import {
  NO_UNIT_RENDERER_CAUSE,
  type ReplicaServices,
  ReplicaUnits,
  replicaDriverWith,
} from "@/deploy/replica-start";
import { EdgeStore, routesFor } from "@/domains/edge-routes";
import { makeEdgeStore } from "@/domains/pg-edge-store";
import { pairBridgeName } from "@/network/pair-bridge";
import { replicaAddressPostgres } from "@/network/replica-address";
import { createPostgresStore } from "@/rpc/pg-store";
import { PanelStore } from "@/rpc/store";
import { drain, type ReplicaMove, VmFleet } from "@/vms/actions";
import { recordingAgentHub } from "./support/agent-hub-fake";
import { type EdgeWorld, fakeEdgeStore } from "./support/edge-fakes";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const DIGEST = `sha256:${"c".repeat(64)}`;
// VM block 4 of the replica plan (10.96.16.0/22) and environment allocation 0: the pair is 10.96.16.0/27, host 2 is the first.
const BLOCK = "4";
const FIRST_ADDRESS = "10.96.16.2";

type SeedOptions = {
  readonly vmState?: string;
  readonly memoryMb?: number;
  readonly capabilities?: string;
};

// One organization with a project, environment, service (one replica), a release being deployed, a host routed to the service,
// and one worker VM. Each call makes its own organization, so tests do not see each other's VMs.
const seed = async (sql: Bun.SQL, options: SeedOptions = {}) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'replica test org', ${`rep-org-${suffix}`}) returning id`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${org.id}, 'replica project', ${`rep-prj-${suffix}`}) returning id`;
  const [env] = await sql`insert into environment (id, project_id, name, kind, subnet_alloc)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard', 0) returning id`;
  const [service] = await sql`insert into service
    (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, cpu_millicores, memory_mb, replicas, exposed)
    values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'api', 8080,
      '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb,
      'custom', 500, ${options.memoryMb ?? 256}, 1, true) returning id`;
  const [release] = await sql`insert into release (id, service_id, number, image_digest, status)
    values (gen_random_uuid(), ${service.id}, 1, ${DIGEST}, 'deploying') returning id`;
  const host = `rep-${suffix}.example.com`;
  await sql`insert into domain (id, service_id, host, kind, verification_token, status)
    values (gen_random_uuid(), ${service.id}, ${host}, 'custom', ${"r".repeat(64)}, 'active')`;
  const capabilities =
    options.capabilities ?? '{"kvm":false,"vtpm":false,"cpus":2,"memoryMb":4096,"diskMb":10240}';
  const [worker] =
    await sql`insert into vm (id, org_id, name, roles, state, capabilities, replica_block)
    values (gen_random_uuid(), ${org.id}, ${`worker-${suffix}`}, '["worker"]'::jsonb,
      ${options.vmState ?? "ready"}, ${capabilities}::text::jsonb, ${BLOCK}) returning id`;
  return {
    orgId: org.id as string,
    serviceId: service.id as string,
    releaseId: release.id as string,
    vmId: worker.id as string,
    envId: env.id as string,
    host,
  };
};

const replicaIdOf = (releaseId: string) => `${releaseId}-0`;

// The platform values the panel does not record (repository, command, network, UID, task limit), fixed for these tests.
const REPOSITORY = "registry.test/api";
const COMMAND = ["sleep", "86400"];
const NETWORK = "rep-test";
const UID = 10000;
const PIDS_LIMIT = 256;

// The real renderer (renderReplicaUnit) over those values, as index.ts wires it over the panel's own values.
const renderer = ReplicaUnits.from(() =>
  Effect.succeed({
    repository: REPOSITORY,
    command: COMMAND,
    network: NETWORK,
    uid: UID,
    pidsLimit: PIDS_LIMIT,
  }),
);

// The unit a placed replica gets: its name, digest and address, the size the seed records (256 MiB), and the values above.
const unitFor = (replicaId: string) =>
  renderReplicaUnit({
    name: replicaId,
    image: `${REPOSITORY}@${DIGEST}`,
    ip: FIRST_ADDRESS,
    network: NETWORK,
    memoryMb: 256,
    pidsLimit: PIDS_LIMIT,
    env: {},
    uid: UID,
    command: COMMAND,
    // T051: the replica resolves through the agent's DNS on its pair gateway (host .1 of 10.96.16.0/27).
    dns: "10.96.16.1",
  });

// The driver over the real Postgres ports, a fake agent hub that answers with `answer`, and the given unit renderer. The services
// live in a ManagedRuntime that stays open for the test process, as index.ts keeps them open for the panel: a scope that closed
// would close the database client under the queries.
const driverFor = async (
  answer: Parameters<typeof recordingAgentHub>[0],
  units: Layer.Layer<ReplicaUnits> = renderer,
  secrets: Layer.Layer<ReplicaSecrets> = noReplicaSecrets,
  edges: EdgeWorld = { orgOf: {}, vms: {}, targets: {} },
) => {
  const hub = recordingAgentHub(answer);
  const context = Layer.mergeAll(
    Layer.succeed(PanelStore, createPostgresStore()),
    hub.layer,
    replicaAddressPostgres.pipe(Layer.provide(PanelDbLive)),
    replicaRowsPostgres.pipe(Layer.provide(PanelDbLive)),
    firewallRowsPostgres.pipe(Layer.provide(PanelDbLive)),
    units,
    Layer.succeed(EdgeStore, fakeEdgeStore(edges)),
    secrets,
  );
  const runtime = ManagedRuntime.make(context);
  const services = await runtime.runPromise(Effect.context<ReplicaServices>());
  return {
    published: hub.published,
    targets: hub.targets,
    services,
    driver: replicaDriverWith(services) satisfies ReplicaDriver,
  };
};

// The operations among the published events (the address sets are events of their own, see addressSetsOf).
const sentOperations = (published: ReadonlyArray<unknown>): ReadonlyArray<AgentOperation> =>
  published.flatMap((event) => (Schema.is(AgentOperationEvent)(event) ? [event.operation] : []));

const rowOf = async (sql: Bun.SQL, replicaId: string) => {
  const [row] =
    await sql`select status, ip, vm_id, release_id from replica where id = ${replicaId}`;
  return row as { status: string; ip: string; vm_id: string; release_id: string } | undefined;
};

test.skipIf(!hasDb)(
  "a deploy with one service and one ready VM sends quadlet.apply then replica.start and records the address",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]),
      );
      expect(outcome).toEqual({ ok: true });

      const operations = sentOperations(published);
      // spec 004 (FR-001 to FR-003): the pair's bridge first, with its name, the gateway of the /27 (.1), and the MTU.
      expect(operations).toEqual([
        {
          op: "bridge.apply",
          name: pairBridgeName(seeded.envId),
          address: "10.96.16.1/27",
          mtu: 1420,
        },
        // spec vm-firewall-ruleset (FR-001): the VM's ruleset names the replica's pair before its unit starts; its content is checked below.
        expect.objectContaining({ op: "nftables.apply" }),
        // The image is pulled onto the VM by its digest, before the unit that names it is installed.
        { op: "image.pull", reference: `${REPOSITORY}@${DIGEST}` },
        {
          op: "quadlet.apply",
          unit: replicaIdOf(seeded.releaseId),
          contents: unitFor(replicaIdOf(seeded.releaseId)),
        },
        {
          op: "replica.start",
          replicaId: replicaIdOf(seeded.releaseId),
          imageDigest: DIGEST,
          desiredVersion: 1,
        },
      ]);
      // spec vm-firewall-ruleset (FR-001): the ruleset holds the replica's address in its pair set.
      const firewall = sentOperations(published).find((op) => op.op === "nftables.apply");
      expect(firewall?.op === "nftables.apply" ? firewall.ruleset : "").toContain(
        "elements = { 10.96.16.2 }",
      );

      const row = await rowOf(sql, replicaIdOf(seeded.releaseId));
      expect(row).toEqual({
        status: "running",
        ip: FIRST_ADDRESS,
        vm_id: seeded.vmId,
        release_id: seeded.releaseId,
      });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a second run of the same step sends nothing: a running replica is done",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      const sentBefore = published.length;
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      expect(published.length).toBe(sentBefore);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "no ready VM fails the step with the named cause, and nothing is sent or recorded",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql, { vmState: "cordoned" });
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]),
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.cause).toBe(
          "no worker VM of this organization is in the ready state, so no replica can be placed",
        );
        expect(outcome.fix.length).toBeGreaterThan(0);
      }
      expect(published.length).toBe(0);
      expect(await rowOf(sql, replicaIdOf(seeded.releaseId))).toBeUndefined();
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a replica that no VM can hold fails the step with the scheduler's cause",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql, { memoryMb: 8192 });
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]),
      );
      expect(outcome).toMatchObject({ ok: false, cause: "no VM can host replica 1 of 1" });
      expect(published.length).toBe(0);
    } finally {
      await sql.close();
    }
  },
);

// spec 004 (FR-004): when the agent refuses the pair's bridge, the replica is not installed and the cause names the bridge.
test.skipIf(!hasDb)(
  "a refused bridge.apply stops the replica before quadlet.apply, and the cause names the bridge",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor((event) =>
        event.kind === "operation" && event.operation.op === "bridge.apply"
          ? { ok: false, cause: "ip link add: permission denied" }
          : { ok: true },
      );
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]),
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.cause).toContain(pairBridgeName(seeded.envId));
      expect(sentOperations(published).map((op) => op.op)).toEqual(["bridge.apply"]);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a replica the agent answers as already running is recorded as running, not started twice",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const replicaId = replicaIdOf(seeded.releaseId);
      // A step that stopped after the row was placed and addressed, before replica.start answered.
      await sql`insert into replica (id, release_id, vm_id, ip, status)
        values (${replicaId}, ${seeded.releaseId}, ${seeded.vmId}, ${FIRST_ADDRESS}, 'placed')`;
      const { published, driver } = await driverFor((event) =>
        event.kind === "operation" && event.operation.op === "replica.start"
          ? { ok: false, cause: `replica ${replicaId} already runs on this VM` }
          : { ok: true },
      );
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId }]),
      );
      expect(outcome).toEqual({ ok: true });
      // spec 004: the bridge is sent again on this placement; the agent answers an existing bridge as success.
      // The image is pulled onto the VM before its unit is installed (image.pull, by digest; see the contract's test).
      expect(sentOperations(published).map((op) => op.op)).toEqual([
        "bridge.apply",
        // spec vm-firewall-ruleset (FR-001): the ruleset is applied after the bridge and before the image and the unit.
        "nftables.apply",
        "image.pull",
        "quadlet.apply",
        "replica.start",
      ]);
      expect((await rowOf(sql, replicaId))?.status).toBe("running");
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "without a unit renderer the step refuses with its cause, and the placed row keeps its VM and address",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const replicaId = replicaIdOf(seeded.releaseId);
      const unconfigured = ReplicaUnits.unconfigured;
      const { published, driver } = await driverFor(() => ({ ok: true }), unconfigured);
      const outcome = await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId }]),
      );
      expect(outcome).toMatchObject({ ok: false, cause: NO_UNIT_RENDERER_CAUSE });
      expect(published.length).toBe(0);
      expect(await rowOf(sql, replicaId)).toMatchObject({ status: "placed", ip: FIRST_ADDRESS });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "the edge source finds the replica address of the service's host after the step",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { driver } = await driverFor(() => ({ ok: true }));
      await driver.scaleNew(
        seeded.serviceId,
        DIGEST,
        plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]),
      );
      const targets = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const db = yield* makePanelDrizzle;
            return yield* makeEdgeStore(db).hostTargetsOf(seeded.orgId);
          }),
        ).pipe(Effect.provide(PanelDbLive)),
      );
      const target = targets.find((item) => item.host === seeded.host);
      expect(target?.ips).toEqual([FIRST_ADDRESS]);
      expect(routesFor(seeded.host, targets)).toMatchObject({
        ok: true,
        value: [{ host: seeded.host, upstreams: [{ ip: FIRST_ADDRESS, port: 8080 }] }],
      });
    } finally {
      await sql.close();
    }
  },
);

// Bug (assessed 2026-11-28, sc004 run): awaitHealth and rollback were refused, so every deploy rolled back at the health step
// and then could not roll back. awaitHealth probes each replica of the deploying release; rollback stops those replicas.
test.skipIf(!hasDb)(
  "awaitHealth probes each replica of the deploying release at its address, port and health path",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      expect(await driver.awaitHealth(seeded.serviceId)).toEqual({ ok: true });
      expect(sentOperations(published).filter((op) => op.op === "replica.health")).toEqual([
        {
          op: "replica.health",
          replicaId: replicaIdOf(seeded.releaseId),
          address: FIRST_ADDRESS,
          port: 8080,
          path: "/healthz",
        },
      ]);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "awaitHealth refuses when the replica does not answer within the threshold, and names the replica and the cause",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set health_check = '{"path":"/healthz","intervalSeconds":1,"timeoutSeconds":2,"threshold":2}'::jsonb where id = ${seeded.serviceId}`;
      const { driver } = await driverFor((event) =>
        event.kind === "operation" && event.operation.op === "replica.health"
          ? { ok: false, cause: "connection refused" }
          : { ok: true },
      );
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      const outcome = await driver.awaitHealth(seeded.serviceId);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.cause).toContain(replicaIdOf(seeded.releaseId));
        expect(outcome.cause).toContain("connection refused");
        expect(outcome.fix.length).toBeGreaterThan(0);
      }
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "rollback stops the replicas of the deploying release, and marks them stopped",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      expect(await driver.rollback(seeded.serviceId)).toEqual({ ok: true });
      expect(sentOperations(published).filter((op) => op.op === "replica.stop")).toEqual([
        { op: "replica.stop", replicaId: replicaIdOf(seeded.releaseId) },
      ]);
      expect((await rowOf(sql, replicaIdOf(seeded.releaseId)))?.status).toBe("stopped");
    } finally {
      await sql.close();
    }
  },
);

// Bug rollback-keeps-new-route: when one edge accepted the new routes and another refused, the rollback stopped the new replicas
// and left the first edge pointing at them. The rollback of an exposed service reloads its edges after the stop.
test.skipIf(!hasDb)(
  "the rollback of an exposed service reloads its edges after stopping the new replicas",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const edge = {
        id: "edge-rollback",
        name: "edge-rollback",
        roles: ["edge"],
        state: "ready",
        lastSeenAt: Date.now(),
        deliveryPublicKey: null,
      };
      const { published, driver } = await driverFor(
        () => ({ ok: true }),
        renderer,
        noReplicaSecrets,
        {
          orgOf: { [seeded.host]: seeded.orgId },
          vms: { [seeded.orgId]: [edge] },
          targets: {
            [seeded.orgId]: [
              {
                host: seeded.host,
                serviceId: seeded.serviceId,
                port: 8080,
                health: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
                ips: ["10.96.16.9"],
              },
            ],
          },
        },
      );
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      expect(await driver.rollback(seeded.serviceId)).toEqual({ ok: true });
      const ops = sentOperations(published).map((op) => op.op);
      expect(ops.lastIndexOf("caddy.reload")).toBeGreaterThan(ops.indexOf("replica.stop"));
    } finally {
      await sql.close();
    }
  },
);

// T056 (gap found on 2026-11-29): a service with secrets gets them on the VM before its unit is installed, and the unit mounts
// the replica's secrets directory read-only at /run/secrets.
test.skipIf(!hasDb)(
  "a replica's secrets are delivered after the firewall and before the image, and its unit mounts them",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set run_user = 1000 where id = ${seeded.serviceId}`;
      const bundle = { v: 1 as const, ephemeralPublicKey: "AAAA", items: [] };
      const withSecrets = Layer.succeed(ReplicaSecrets, {
        bundleFor: () => Effect.succeed(bundle),
      });
      const { published, driver } = await driverFor(() => ({ ok: true }), renderer, withSecrets);
      const replicaId = replicaIdOf(seeded.releaseId);
      expect(
        await driver.scaleNew(
          seeded.serviceId,
          DIGEST,
          plan([], [{ releaseNumber: 1, replicaId }]),
        ),
      ).toEqual({
        ok: true,
      });
      const operations = sentOperations(published);
      expect(operations.map((op) => op.op)).toEqual([
        "bridge.apply",
        "nftables.apply",
        "secrets.deliver",
        "image.pull",
        "quadlet.apply",
        "replica.start",
      ]);
      const delivered = operations.find((op) => op.op === "secrets.deliver");
      expect(delivered?.op === "secrets.deliver" ? delivered.unit : "").toBe(replicaId);
      const unit = operations.find((op) => op.op === "quadlet.apply");
      expect(unit?.op === "quadlet.apply" ? unit.contents : "").toContain(
        `Volume=/run/scalia/secrets/${replicaId}:/run/secrets:ro`,
      );
    } finally {
      await sql.close();
    }
  },
);

// T051 (gap found on 2026-11-29): once a replica runs, its VM gets the internal DNS set of its environment.
test.skipIf(!hasDb)(
  "a running replica is published in its environment's address set to its VM",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const [names] =
        await sql`select s.name as service, e.name as env, p.slug as project from service s
      join environment e on e.id = s.env_id join project p on p.id = e.project_id where s.id = ${seeded.serviceId}`;
      const { published, targets, driver } = await driverFor(() => ({ ok: true }));
      const replicaId = replicaIdOf(seeded.releaseId);
      await driver.scaleNew(seeded.serviceId, DIGEST, plan([], [{ releaseNumber: 1, replicaId }]));
      const sets = published.flatMap((event, index) =>
        Schema.is(AddressSetsEvent)(event) && targets[index] === seeded.vmId ? [event.sets] : [],
      );
      expect(sets.at(-1)?.[`${names.project}.${names.env}`]).toContainEqual({
        service: names.service,
        ip: FIRST_ADDRESS,
        healthy: true,
      });
    } finally {
      await sql.close();
    }
  },
);

// T074 (audit, 2026-11-29): a drain sent only replica.start to the target, which had no unit, address, bridge or firewall.
// The move now makes the copy the way a deploy does, probes it, and only then stops the source copy.
test.skipIf(!hasDb)(
  "a moved replica is created on the target with its own address and probed, then the source copy stops",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set exposed = false where id = ${seeded.serviceId}`;
      const [target] =
        await sql`insert into vm (id, org_id, name, roles, state, capabilities, replica_block)
        values (gen_random_uuid(), ${seeded.orgId}, ${`target-${crypto.randomUUID().slice(0, 8)}`}, '["worker"]'::jsonb,
          'ready', '{"kvm":false,"vtpm":false,"cpus":2,"memoryMb":4096,"diskMb":10240}'::jsonb, '5') returning id`;
      const { published, targets, services, driver } = await driverFor(() => ({ ok: true }));
      const replicaId = replicaIdOf(seeded.releaseId);
      expect(
        await driver.scaleNew(
          seeded.serviceId,
          DIGEST,
          plan([], [{ releaseNumber: 1, replicaId }]),
        ),
      ).toEqual({
        ok: true,
      });
      const before = published.length;
      const exit = await Effect.runPromise(
        moveReplicaProgram(replicaId, target.id).pipe(Effect.provideContext(services), Effect.exit),
      );
      expect(exit._tag).toBe("Success");
      const sent = published
        .slice(before)
        .flatMap((event, index) =>
          Schema.is(AgentOperationEvent)(event)
            ? [[targets[before + index], event.operation.op]]
            : [],
        );
      expect(sent).toEqual([
        [target.id, "bridge.apply"],
        [target.id, "nftables.apply"],
        [target.id, "image.pull"],
        [target.id, "quadlet.apply"],
        [target.id, "replica.start"],
        [target.id, "replica.health"],
        [seeded.vmId, "replica.stop"],
        [seeded.vmId, "nftables.apply"],
      ]);
      const row = await rowOf(sql, replicaId);
      expect(row?.vm_id).toBe(target.id);
      expect(row?.ip).not.toBe(FIRST_ADDRESS);
    } finally {
      await sql.close();
    }
  },
);

// spec vm-firewall-ruleset (FR-004): a rollback stops the replicas and re-applies their VM's ruleset without them, so the
// stopped replicas' addresses leave the VM's firewall. The ruleset sent before the rollback named them.
test.skipIf(!hasDb)(
  "a rollback re-applies the VM's ruleset without the stopped replicas @vm-firewall-ruleset @FR-004",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const { published, driver } = await driverFor(() => ({ ok: true }));
      const actions = plan([], [{ releaseNumber: 1, replicaId: replicaIdOf(seeded.releaseId) }]);
      expect(await driver.scaleNew(seeded.serviceId, DIGEST, actions)).toEqual({ ok: true });
      expect(await driver.rollback(seeded.serviceId)).toEqual({ ok: true });
      const rulesets = sentOperations(published).flatMap((op) =>
        op.op === "nftables.apply" ? [op.ruleset] : [],
      );
      expect(rulesets.length).toBeGreaterThanOrEqual(2);
      expect(rulesets[0]).toContain(FIRST_ADDRESS);
      expect(rulesets[rulesets.length - 1]).not.toContain(FIRST_ADDRESS);
    } finally {
      await sql.close();
    }
  },
);

// spec vm-firewall-ruleset (FR-004): once the superseded replicas are stopped, their VM's ruleset is re-applied without them.
test.skipIf(!hasDb)(
  "a superseded replica leaves its VM's ruleset when it is stopped @vm-firewall-ruleset @FR-004 @vm-firewall-ruleset @SC-003",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set exposed = false where id = ${seeded.serviceId}`;
      const oldReleaseId = crypto.randomUUID();
      const oldReplicaId = `${oldReleaseId}-0`;
      await sql`insert into release (id, service_id, number, image_digest, status)
        values (${oldReleaseId}, ${seeded.serviceId}, 0, ${DIGEST}, 'live')`;
      await sql`insert into replica (id, release_id, vm_id, ip, status)
        values (${oldReplicaId}, ${oldReleaseId}, ${seeded.vmId}, '10.96.16.250', 'running')`;
      const { published, driver } = await driverFor(() => ({ ok: true }));
      expect(await driver.shiftTraffic(seeded.serviceId, DIGEST)).toEqual({ ok: true });
      const rulesets = sentOperations(published).flatMap((op) =>
        op.op === "nftables.apply" ? [op.ruleset] : [],
      );
      expect(rulesets.length).toBeGreaterThanOrEqual(1);
      expect(rulesets[rulesets.length - 1]).not.toContain("10.96.16.250");
    } finally {
      await sql.close();
    }
  },
);

// Bug (assessed 2026-11-28, sc004 run): a successful deploy marked the previous release superseded, but its replicas kept running.
// Once traffic has moved to the new replicas (the traffic step), the replicas of the release that was live are stopped; the
// new release's replicas are not touched.
test.skipIf(!hasDb)(
  "the traffic step stops the replicas of the release that was live, and keeps the new release's replicas",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set exposed = false where id = ${seeded.serviceId}`;
      const oldReleaseId = crypto.randomUUID();
      const oldReplicaId = `${oldReleaseId}-0`;
      await sql`insert into release (id, service_id, number, image_digest, status)
        values (${oldReleaseId}, ${seeded.serviceId}, 0, ${DIGEST}, 'live')`;
      await sql`insert into replica (id, release_id, vm_id, ip, status)
        values (${oldReplicaId}, ${oldReleaseId}, ${seeded.vmId}, '10.96.16.250', 'running')`;
      const { published, driver } = await driverFor(() => ({ ok: true }));
      expect(await driver.shiftTraffic(seeded.serviceId, DIGEST)).toEqual({ ok: true });
      expect(sentOperations(published).filter((op) => op.op === "replica.stop")).toEqual([
        { op: "replica.stop", replicaId: oldReplicaId },
      ]);
      expect((await rowOf(sql, oldReplicaId))?.status).toBe("stopped");
    } finally {
      await sql.close();
    }
  },
);

// Bug placement-stacks-replicas: the spread counted the service's replicas of every release. With the live release stacked
// on one worker, each new replica went to the other one, so the new release stacked too. The spread counts the replicas of
// the release being placed; the superseded ones stop after the traffic shift.
test.skipIf(!hasDb)(
  "the replicas of a new release spread over the workers, whatever VM the live release holds",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set exposed = false where id = ${seeded.serviceId}`;
      const [other] =
        await sql`insert into vm (id, org_id, name, roles, state, capabilities, replica_block)
        values (gen_random_uuid(), ${seeded.orgId}, ${`other-${crypto.randomUUID().slice(0, 8)}`}, '["worker"]'::jsonb,
          'ready', '{"kvm":false,"vtpm":false,"cpus":2,"memoryMb":4096,"diskMb":10240}'::jsonb, '5') returning id`;
      const live = crypto.randomUUID();
      await sql`insert into release (id, service_id, number, image_digest, status)
        values (${live}, ${seeded.serviceId}, 0, ${DIGEST}, 'live')`;
      for (const index of [0, 1])
        await sql`insert into replica (id, release_id, vm_id, ip, status)
          values (${`${live}-${index}`}, ${live}, ${other.id}, ${`10.96.20.${index + 2}`}, 'running')`;
      const { driver } = await driverFor(() => ({ ok: true }));
      const ids = [`${seeded.releaseId}-0`, `${seeded.releaseId}-1`];
      expect(
        await driver.scaleNew(
          seeded.serviceId,
          DIGEST,
          plan(
            [],
            ids.map((replicaId) => ({ releaseNumber: 1, replicaId })),
          ),
        ),
      ).toEqual({ ok: true });
      const vms = await Promise.all(ids.map(async (id) => (await rowOf(sql, id))?.vm_id));
      expect(new Set(vms)).toEqual(new Set([seeded.vmId, other.id]));
    } finally {
      await sql.close();
    }
  },
);

// Bug drain-stopped-replicas: the drain read every replica row from the store, stopped ones included, with no release, so a
// VM that ever ran a failed or superseded release refused every drain ("has no release recorded"). The drain moves the
// replicas that hold work on the VM, each with its release's digest and number.
test.skipIf(!hasDb)(
  "a drain moves only the running replicas of the VM, each with its release",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update service set exposed = false where id = ${seeded.serviceId}`;
      const [other] =
        await sql`insert into vm (id, org_id, name, roles, state, capabilities, replica_block)
        values (gen_random_uuid(), ${seeded.orgId}, ${`other-${crypto.randomUUID().slice(0, 8)}`}, '["worker"]'::jsonb,
          'ready', '{"kvm":false,"vtpm":false,"cpus":2,"memoryMb":4096,"diskMb":10240}'::jsonb, '5') returning id`;
      const failed = crypto.randomUUID();
      await sql`insert into release (id, service_id, number, image_digest, status)
        values (${failed}, ${seeded.serviceId}, 0, ${DIGEST}, 'failed')`;
      await sql`insert into replica (id, release_id, vm_id, ip, status)
        values (${`${failed}-0`}, ${failed}, ${seeded.vmId}, '10.96.16.9', 'stopped')`;
      const { services, driver } = await driverFor(() => ({ ok: true }));
      const replicaId = replicaIdOf(seeded.releaseId);
      expect(
        await driver.scaleNew(
          seeded.serviceId,
          DIGEST,
          plan([], [{ releaseNumber: 1, replicaId }]),
        ),
      ).toEqual({ ok: true });
      await sql`update vm set state = 'cordoned' where id = ${seeded.vmId}`;
      const moved: ReplicaMove[] = [];
      const fleet = storeFleet({
        store: Context.get(services, PanelStore),
        revoke: () => Effect.void,
        send: () => Effect.succeed({ ok: true }),
        move: (move) => Effect.sync(() => void moved.push(move)),
        replicas: drainableReplicas.pipe(Effect.provideContext(services)),
      });
      const count = await Effect.runPromise(
        drain(seeded.vmId, 0).pipe(Effect.provideService(VmFleet, fleet)),
      );
      expect(count).toBe(1);
      expect(moved).toEqual([
        {
          replicaId,
          fromVmId: seeded.vmId,
          toVmId: other.id,
          imageDigest: DIGEST,
          desiredVersion: 1,
        },
      ]);
    } finally {
      await sql.close();
    }
  },
);
