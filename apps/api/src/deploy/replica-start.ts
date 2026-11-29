// The replica create path of a deploy: the scaleNew step (T040, T044). For each planned create, the replica is placed on a
// ready worker VM of the service's organization (scheduler/schedule.ts place), its row is recorded, its address is allocated
// (network/ipam.ts through network/replica-address.ts), its unit is rendered, and quadlet.apply then replica.start are sent to
// that VM over the agent transport. awaitHealth, shiftTraffic and rollback stay refused (deploy/driver.ts).
//
// Idempotency: a replica whose row is "running" gets no further send. A replica the agent answers "already runs" to is
// recorded as running. A placed row keeps its VM and address, so a step that stopped midway resumes on the same VM.
import {
  Conflict,
  NoCapacity,
  type ReplicaSpec,
  renderReplicaUnit,
  SECRETS_ROOT,
} from "@scalia/contracts";
import { classLimits, RESOURCE_CLASS_NAMES } from "@scalia/domain";
import { Context, Duration, Effect, Layer } from "effect";
import type { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import type { ReplicaDriver } from "@/deploy/driver";
import { unconfiguredReplicaDriver } from "@/deploy/driver";
import type { FirewallRows } from "@/deploy/firewall-rows";
import type { StepOutcome } from "@/deploy/operation";
import type { ReplicaAction } from "@/deploy/plan";
import { type PlatformField, readPlatform } from "@/deploy/platform-values";
import {
  type LoadedReplica,
  type ReplicaRow,
  ReplicaRows,
  type WorkerVm,
} from "@/deploy/replica-rows";
import { ReplicaSecrets } from "@/deploy/replica-secrets";
import { routeServiceTraffic } from "@/deploy/traffic";
import { applyVmFirewall, applyVmFirewalls, publishAddressSets } from "@/deploy/vm-firewall";
import type { EdgeStore } from "@/domains/edge-routes";
import { pairGateway, pairSubnet, type Result, replicaIp } from "@/network/ipam";
import { PAIR_BRIDGE_MTU, pairBridgeName } from "@/network/pair-bridge";
import { assignReplicaAddress, type ReplicaAddress } from "@/network/replica-address";
import { serviceTarget } from "@/rpc/access";
import type { ReleaseRecord, ServiceRecord } from "@/rpc/store";
import { PanelStore } from "@/rpc/store";
import { place, type VmSlot } from "@/scheduler/schedule";
import type { VmStateName } from "@/vms/state";

// The unit of a replica is rendered by renderReplicaUnit (packages/contracts/src/replica-unit.ts): the renderer and the rules the
// agent checks every unit with. The panel records a service's size, a release's digest and its platform values (spec 003: the
// repository on the release; the command, run user and pids limit on the service). The network is the environment's pair.
// Nothing is guessed: a missing value refuses the replica (platformFromRecords).
export type UnitInput = {
  readonly replicaId: string;
  readonly ip: string;
  readonly imageDigest: string;
  readonly memoryMb: number;
  readonly cpuMillicores: number;
  readonly service: ServiceRecord;
  readonly release: ReleaseRecord;
  // SECRETS_ROOT/<replica> when the service has secrets delivered to this replica (deploy/replica-secrets.ts).
  readonly secretsDir?: string;
  // The pair gateway (no prefix length): the replica's resolver, the agent's DNS (T051).
  readonly dns?: string;
};

// The platform values of a replica that the panel does not record. The unit's image is repository@imageDigest.
export type UnitPlatform = {
  readonly repository: string;
  // The argv the replica runs (Exec=).
  readonly command: ReadonlyArray<string>;
  // The network of the replica's pair on its VM.
  readonly network: string;
  // The non-root UID the process runs as in the container.
  readonly uid: number;
  // The task limit of the replica's cgroup (at least 256 under gVisor).
  readonly pidsLimit: number;
};

export const NO_UNIT_RENDERER_CAUSE =
  "no replica unit renderer is connected, so no replica unit is rendered and nothing is sent to the VM";
export const NO_UNIT_RENDERER_FIX =
  "Connect the renderer with ReplicaUnits.from and the platform values of the replica. No replica was started.";
export const UNRECORDED_PLATFORM_FIX =
  "Record the missing values (service.update for the command, run user and pids limit; a new release with its image repository), then deploy again. No replica was started.";
const RENDER_REFUSED_FIX =
  "Correct the value the cause names (the release, the service or the platform values), then deploy again. No replica was started.";

// The names the cause uses for each platform field (the wire names are camel case).
const FIELD_NAMES: Record<PlatformField, string> = {
  imageRepository: "image repository",
  command: "command",
  runUser: "run user",
  pidsLimit: "pids limit",
};

// The platform values of a replica, read from its service and release records (spec 003, FR-006 to FR-008). A missing value
// refuses the replica before any unit is sent: the cause names every missing value. The network is the environment's pair (FR-003).
export const platformFromRecords = (input: UnitInput): Effect.Effect<UnitPlatform, Conflict> => {
  const reading = readPlatform(input.service, input.release);
  if (reading.ok) return Effect.succeed(reading.values);
  const parts: string[] = [];
  if (reading.missing.length > 0)
    parts.push(`no recorded ${reading.missing.map((field) => FIELD_NAMES[field]).join(", ")}`);
  if (reading.noEnvironment) parts.push("no environment, so no pair to place its replica in");
  return Effect.fail(
    new Conflict({
      cause: `service ${input.service.id} has ${parts.join(" and ")}, so its replica unit cannot be rendered`,
      fix: UNRECORDED_PLATFORM_FIX,
    }),
  );
};

// One replica's unit: the panel's records and the platform values make the spec, and renderReplicaUnit either writes the unit or
// refuses it. Its refusal is the cause (it names the value); the fix says what to change.
const renderUnit = Effect.fnUntraced(function* (
  platform: (input: UnitInput) => Effect.Effect<UnitPlatform, Conflict>,
  input: UnitInput,
) {
  const values = yield* platform(input);
  const spec: ReplicaSpec = {
    name: input.replicaId,
    image: imageOf(values, input),
    ip: input.ip,
    network: values.network,
    memoryMb: input.memoryMb,
    pidsLimit: values.pidsLimit,
    // The panel records no plain environment values; secrets are files under /run/secrets, mounted when delivered.
    env: {},
    uid: values.uid,
    command: values.command,
    ...(input.secretsDir === undefined ? {} : { secretsDir: input.secretsDir }),
    ...(input.dns === undefined ? {} : { dns: input.dns }),
  };
  return yield* Effect.try({
    try: () => renderReplicaUnit(spec),
    catch: (error) =>
      new Conflict({
        cause: error instanceof Error ? error.message : String(error),
        fix: RENDER_REFUSED_FIX,
      }),
  });
});

export class ReplicaUnits extends Context.Service<
  ReplicaUnits,
  {
    readonly render: (input: UnitInput) => Effect.Effect<string, Conflict>;
    // The image the unit runs, by digest: the reference the VM pulls (image.pull) before the unit is installed.
    readonly reference: (input: UnitInput) => Effect.Effect<string, Conflict>;
  }
>()("api/deploy/ReplicaUnits") {
  // The default renderer: renders every replica's unit from the panel's records and the given platform values.
  static readonly from = (platform: (input: UnitInput) => Effect.Effect<UnitPlatform, Conflict>) =>
    Layer.succeed(ReplicaUnits, {
      render: (input) => renderUnit(platform, input),
      reference: (input) => platform(input).pipe(Effect.map((values) => imageOf(values, input))),
    });
  static readonly unconfigured = Layer.succeed(ReplicaUnits, {
    render: () =>
      Effect.fail(new Conflict({ cause: NO_UNIT_RENDERER_CAUSE, fix: NO_UNIT_RENDERER_FIX })),
    reference: () =>
      Effect.fail(new Conflict({ cause: NO_UNIT_RENDERER_CAUSE, fix: NO_UNIT_RENDERER_FIX })),
  });
}

// The image a replica runs: its repository from the platform values, pinned by the release's digest.
const imageOf = (values: UnitPlatform, input: UnitInput): string =>
  `${values.repository}@${input.imageDigest}`;

// The agent's answer to replica.start when the replica already runs on the VM (apps/agent/src/exec/replica-ops.ts).
// The agent sends its refusal as text, so this one pattern is the only place that reads it.
const ALREADY_RUNNING = /already runs on this VM/;
const REFUSAL_FIX =
  "read the refusal in the journal of scalia-agent-exec.service on the VM; the replica is not started";

type Step = Conflict | NoCapacity;
// The services the replica step needs. The wiring builds them once and keeps their scope open for the process (index.ts).
export type ReplicaServices =
  | PanelStore
  | AgentHub
  | ReplicaAddress
  | ReplicaRows
  | ReplicaUnits
  | EdgeStore
  | FirewallRows
  | ReplicaSecrets;

const refuse = (cause: string, fix: string): Conflict => new Conflict({ cause, fix });

// The first free replica host of a pair: .2 to .31 (network/ipam.ts replicaIp). `used` holds the addresses taken on the VM.
export const freeHost = (
  subnet: string,
  used: ReadonlySet<string>,
): Result<{ readonly host: number; readonly ip: string }> => {
  for (let host = 2; host <= 31; host++) {
    const ip = replicaIp(subnet, host);
    if (ip.ok && !used.has(ip.value)) return { ok: true, value: { host, ip: ip.value } };
  }
  return {
    ok: false,
    cause: `no replica address is free in the pair subnet ${subnet}`,
    fix: "Stop a replica on this VM to free its address, or place the replica on another VM",
  };
};

const sum = (values: ReadonlyArray<number>): number =>
  values.reduce<number>((total, value) => total + value, 0);

// What a loaded replica holds: its class's size, as sizingOf sizes a new replica (bug placement-stacks-replicas: a named class
// records no numbers on the service, so reading them counted the replica as 0). A service the class table refuses holds 0.
const heldBy = (replica: LoadedReplica): Sizing => {
  const sized = sizingOf({
    id: replica.serviceId,
    ...(replica.resourceClass === null ? {} : { resourceClass: replica.resourceClass }),
    ...(replica.memoryMb === null ? {} : { memoryMb: replica.memoryMb }),
    ...(replica.cpuMillicores === null ? {} : { cpuMillicores: replica.cpuMillicores }),
  });
  return sized.ok ? sized.value : { memoryMb: 0, cpuMillicores: 0 };
};

// The scheduler's slots for the given workers: capacity minus what the replicas already on each VM hold. A VM without recorded
// capabilities has no capacity, so the scheduler refuses it with its own cause.
export const slotsOf = (
  workers: ReadonlyArray<WorkerVm>,
  loaded: ReadonlyArray<LoadedReplica>,
): ReadonlyArray<VmSlot> =>
  workers.map((worker) => {
    const held = loaded.filter((replica) => replica.vmId === worker.id).map(heldBy);
    return {
      id: worker.id,
      roles: worker.roles,
      kvm: worker.capabilities?.kvm ?? false,
      freeMemMb: (worker.capabilities?.memoryMb ?? 0) - sum(held.map((r) => r.memoryMb)),
      freeCpu: (worker.capabilities?.cpus ?? 0) * 1000 - sum(held.map((r) => r.cpuMillicores)),
      // The worker rows come from the vm table, which only ever holds VmState names (vms/state.ts writes them).
      state: worker.state as VmStateName,
    };
  });

type Sizing = { readonly memoryMb: number; readonly cpuMillicores: number };

// The memory and CPU the scheduler places a replica with. service.create stores only the name of a named class, so a named
// class is sized from the class table; custom is sized by the numbers the service recorded.
export const sizingOf = (
  service: Pick<ServiceRecord, "id" | "resourceClass" | "memoryMb" | "cpuMillicores">,
): Result<Sizing> => {
  const name = RESOURCE_CLASS_NAMES.find((candidate) => candidate === service.resourceClass);
  if (name === undefined)
    return {
      ok: false,
      cause: `service ${service.id} has no resource class, so the scheduler cannot size its replicas`,
      fix: "Set the service's resource class, then deploy again",
    };
  const custom =
    service.memoryMb === undefined || service.cpuMillicores === undefined
      ? undefined
      : { cpuMillicores: service.cpuMillicores, memoryMb: service.memoryMb };
  const sized = classLimits(name, custom);
  if (!sized.ok) return { ok: false, cause: sized.error.cause, fix: sized.error.fix };
  return { ok: true, value: sized.value };
};

export type CreateInput = {
  readonly service: ServiceRecord;
  readonly sizing: Sizing;
  readonly orgId: string;
  readonly release: ReleaseRecord;
  readonly replicaId: string;
  readonly imageDigest: string;
};

// Chooses the VM with the scheduler and records the row as placed. Refuses with the named cause when no ready worker exists.
const placeReplica = Effect.fnUntraced(function* (input: CreateInput) {
  const rows = yield* ReplicaRows;
  const workers = yield* rows.workersOf(input.orgId);
  const ready = workers.filter(
    (worker) => worker.state === "ready" && worker.roles.includes("worker"),
  );
  if (ready.length === 0)
    return yield* Effect.fail(
      new NoCapacity({
        cause:
          "no worker VM of this organization is in the ready state, so no replica can be placed",
        fix: "Register a worker VM and wait until it reports ready, then deploy again",
      }),
    );
  const loaded = yield* rows.loaded;
  const choice = place(slotsOf(ready, loaded), {
    replicas: 1,
    memMb: input.sizing.memoryMb,
    cpu: input.sizing.cpuMillicores,
    needsKvm: false,
    // The spread counts this release's replicas (bug placement-stacks-replicas): the live release's stop after the shift.
    usedVmIds: loaded
      .filter((replica) => replica.releaseId === input.release.id)
      .map((replica) => replica.vmId),
  });
  if (!choice.ok)
    return yield* Effect.fail(new NoCapacity({ cause: choice.cause, fix: choice.fix }));
  const [vmId] = choice.vmIds;
  if (vmId === undefined)
    return yield* Effect.fail(
      new NoCapacity({ cause: "the scheduler chose no VM", fix: "Check the worker VMs" }),
    );
  yield* rows.place({ id: input.replicaId, releaseId: input.release.id, vmId });
  return {
    id: input.replicaId,
    releaseId: input.release.id,
    vmId,
    ip: null,
    status: "placed",
  } satisfies ReplicaRow;
});

// The pair of an environment on a VM (spec 004): the VM's /22 block (vm.replica_block) and the environment's allocation pick
// the /27 subnet; the bridge is the pair's name, and its gateway is host .1 of the subnet. Refused by name when the VM or the
// environment lacks the record it needs. Replicas and managed databases (databases/provision.ts) join the same pair.
export const environmentPair = Effect.fnUntraced(function* (
  orgId: string,
  vmId: string,
  envId: string | undefined,
  what: string,
) {
  const rows = yield* ReplicaRows;
  const workers = yield* rows.workersOf(orgId);
  const vm = workers.find((worker) => worker.id === vmId);
  if (vm === undefined)
    return yield* Effect.fail(
      refuse(`VM ${vmId} of ${what} is not recorded`, "Check the VM's registration"),
    );
  const block = vm.replicaBlock;
  if (block === null || !/^\d+$/.test(block))
    return yield* Effect.fail(
      refuse(
        `VM ${vmId} has no replica block, so the addresses of ${what} cannot be allocated`,
        "Record the VM's /22 block index in vm.replica_block, then try again",
      ),
    );
  const alloc = envId === undefined ? null : yield* rows.subnetAllocOf(envId);
  if (envId === undefined || alloc === null)
    return yield* Effect.fail(
      refuse(
        `the environment of ${what} has no subnet allocation`,
        "Assign the environment a subnet allocation, then try again",
      ),
    );
  const subnet = pairSubnet(Number(block), alloc);
  if (!subnet.ok) return yield* Effect.fail(refuse(subnet.cause, subnet.fix));
  const gateway = pairGateway(subnet.value);
  if (!gateway.ok) return yield* Effect.fail(refuse(gateway.cause, gateway.fix));
  return { subnet: subnet.value, bridge: pairBridgeName(envId), gateway: gateway.value };
});

const pairOn = (input: CreateInput, placed: ReplicaRow) =>
  environmentPair(input.orgId, placed.vmId, input.service.envId, `replica ${placed.id}`);

// Allocates the replica's address: the first free host of the pair subnet. replica-address.ts writes it to the row.
const allocateAddress = Effect.fnUntraced(function* (input: CreateInput, placed: ReplicaRow) {
  const rows = yield* ReplicaRows;
  const pair = yield* pairOn(input, placed);
  const loaded = yield* rows.loaded;
  const used = new Set([
    ...loaded.flatMap((replica) =>
      replica.vmId === placed.vmId && replica.ip !== null ? [replica.ip] : [],
    ),
    ...(yield* rows.reservedIps(placed.vmId)),
  ]);
  const host = freeHost(pair.subnet, used);
  if (!host.ok) return yield* Effect.fail(refuse(host.cause, host.fix));
  // ReplicaAddress is the one write of the address; assignReplicaAddress fails with a Conflict when the row is missing.
  return yield* assignReplicaAddress(input.replicaId, pair.subnet, host.value.host);
});

// One planned create. A running replica is done; a placed one resumes on its VM; a new one is placed first.
export const createReplica = Effect.fnUntraced(function* (input: CreateInput) {
  const rows = yield* ReplicaRows;
  const existing = yield* rows.find(input.replicaId);
  if (existing?.status === "running") return;
  const placed = existing ?? (yield* placeReplica(input));
  const ip = placed.ip ?? (yield* allocateAddress(input, placed));
  const pair = yield* pairOn(input, placed);
  const units = yield* ReplicaUnits;
  // The service's secrets, sealed for this VM (T056). With a bundle, the unit mounts the replica's secrets directory.
  const secrets = yield* (yield* ReplicaSecrets).bundleFor(input.service.id, placed.vmId);
  const unitInput: UnitInput = {
    replicaId: input.replicaId,
    ip,
    imageDigest: input.imageDigest,
    memoryMb: input.sizing.memoryMb,
    cpuMillicores: input.sizing.cpuMillicores,
    service: input.service,
    release: input.release,
    ...(secrets === undefined ? {} : { secretsDir: `${SECRETS_ROOT}/${input.replicaId}` }),
    dns: pair.gateway.split("/")[0] ?? pair.gateway,
  };
  const contents = yield* units.render(unitInput);
  const send = yield* makeAgentTransport(placed.vmId);
  // Spec 004 (FR-001 to FR-005): the pair's bridge exists on the VM before the unit that uses it is installed. The agent
  // treats an existing bridge as success, so this is sent on every placement.
  const bridged = yield* send({
    op: "bridge.apply",
    name: pair.bridge,
    address: pair.gateway,
    mtu: PAIR_BRIDGE_MTU,
  });
  if (!bridged.ok)
    return yield* Effect.fail(
      refuse(
        `bridge.apply of ${pair.bridge} was refused by VM ${placed.vmId}: ${bridged.cause}`,
        REFUSAL_FIX,
      ),
    );
  // Spec vm-firewall-ruleset (FR-001, FR-006): the VM's ruleset names this replica's pair before the unit that uses it starts,
  // so the replica's traffic passes the forward chain. A refused apply refuses the placement with its cause.
  yield* applyVmFirewall(placed.vmId);
  if (secrets !== undefined) {
    // The secret files are owned by the replica's run user, which the platform values record.
    const uid = input.service.runUser;
    if (uid === undefined)
      return yield* Effect.fail(
        refuse(
          `service ${input.service.id} has secrets but no recorded run user, so its secret files have no owner`,
          UNRECORDED_PLATFORM_FIX,
        ),
      );
    const delivered = yield* send({
      op: "secrets.deliver",
      unit: input.replicaId,
      uid,
      bundle: secrets,
    });
    if (!delivered.ok)
      return yield* Effect.fail(
        refuse(
          `secrets.deliver of ${input.replicaId} was refused by VM ${placed.vmId}: ${delivered.cause}`,
          REFUSAL_FIX,
        ),
      );
  }
  // The image is pulled onto the VM by its digest before the unit that names it is installed: replica.start finds it stored, and
  // the agent verifies its signature there. A pull the VM refuses stops the replica with the cause.
  const reference = yield* units.reference(unitInput);
  const pulled = yield* send({ op: "image.pull", reference });
  if (!pulled.ok)
    return yield* Effect.fail(
      refuse(
        `image.pull of ${reference} was refused by VM ${placed.vmId}: ${pulled.cause}`,
        REFUSAL_FIX,
      ),
    );
  const installed = yield* send({ op: "quadlet.apply", unit: input.replicaId, contents });
  if (!installed.ok)
    return yield* Effect.fail(
      refuse(
        `quadlet.apply of ${input.replicaId} was refused by VM ${placed.vmId}: ${installed.cause}`,
        REFUSAL_FIX,
      ),
    );
  const started = yield* send({
    op: "replica.start",
    replicaId: input.replicaId,
    imageDigest: input.imageDigest,
    desiredVersion: input.release.number,
  });
  if (!started.ok && !ALREADY_RUNNING.test(started.cause))
    return yield* Effect.fail(
      refuse(
        `replica.start of ${input.replicaId} was refused by VM ${placed.vmId}: ${started.cause}`,
        REFUSAL_FIX,
      ),
    );
  yield* rows.setStatus(input.replicaId, "running");
  // The internal DNS names the replica now that it runs (T051).
  yield* publishAddressSets();
});

// The scaleNew program. Creates run one after another, because each placement reads the capacity the previous one took.
const scaleNewProgram = Effect.fnUntraced(function* (
  serviceId: string,
  imageDigest: string,
  actions: ReadonlyArray<ReplicaAction>,
) {
  const store = yield* PanelStore;
  const service = yield* Effect.promise(() => store.services.get(serviceId));
  if (service === undefined)
    return yield* Effect.fail(
      refuse(
        `service ${serviceId} is not recorded`,
        "Check the service id, or create the service first",
      ),
    );
  const removes = actions.filter((action) => action.kind === "remove");
  if (removes.length > 0)
    return yield* Effect.fail(
      refuse(
        `replicas ${removes.map((action) => action.replicaId).join(", ")} would be removed, and this step does not stop replicas`,
        "scale-in needs replica.stop, which this step does not send yet; no replica was changed",
      ),
    );
  const sizing = sizingOf(service);
  if (!sizing.ok) return yield* Effect.fail(refuse(sizing.cause, sizing.fix));
  const target = yield* Effect.promise(() => serviceTarget(store, service));
  const releases = yield* Effect.promise(() => store.releases.list(serviceId));
  yield* Effect.forEach(
    actions.filter((action) => action.kind === "create"),
    (action) => {
      const release = releases.find((item) => item.number === action.releaseNumber);
      if (release === undefined)
        return Effect.fail(
          refuse(
            `release ${action.releaseNumber} of service ${serviceId} is not recorded`,
            "Deploy the release first, so its row exists, then start the deploy again",
          ),
        );
      return createReplica({
        service,
        sizing: sizing.value,
        orgId: target.orgId,
        release,
        replicaId: action.replicaId,
        imageDigest,
      });
    },
    { discard: true },
  );
});

// The Promise boundary of the step: the ReplicaDriver port is a Promise (deploy/driver.ts), so the Effect program runs here once
// per step, with the services the wiring built. A refusal becomes the step's cause and fix. A defect rejects, and the engine
// records it as the step's stopped error (deploy/operation.ts runOnce).
// The replicas the deploy created: the loaded replicas of the service whose release is deploying (placed or running).
const deployingReplicas = Effect.fnUntraced(function* (serviceId: string) {
  const store = yield* PanelStore;
  const rows = yield* ReplicaRows;
  const releases = yield* Effect.promise(() => store.releases.list(serviceId));
  const deploying = new Set(
    releases.filter((release) => release.status === "deploying").map((release) => release.id),
  );
  const loaded = yield* rows.loaded;
  return loaded.filter(
    (replica) => replica.serviceId === serviceId && deploying.has(replica.releaseId),
  );
});

// The agent's answer when the replica is not running on the VM (apps/agent/src/exec/replica-ops.ts): a replica already stopped.
const NOT_RUNNING = /does not run on this VM/;

// awaitHealth: each replica of the deploying release answers its health path. A replica that does not answer within the
// threshold (health check: threshold attempts, intervalSeconds apart) fails the step, and the cause names the replica.
const awaitHealthProgram = Effect.fnUntraced(function* (serviceId: string) {
  const store = yield* PanelStore;
  const service = yield* Effect.promise(() => store.services.get(serviceId));
  if (service?.port === undefined || service.healthCheck === undefined)
    return yield* Effect.fail(
      refuse(
        `service ${serviceId} has no port or health check, so its replicas cannot be probed`,
        "Set the service's port and health check, then deploy again",
      ),
    );
  for (const replica of yield* deployingReplicas(serviceId))
    yield* probeReplica(service.port, service.healthCheck, replica);
});

// One replica answers its health path within the threshold (threshold attempts, intervalSeconds apart), or the cause names it.
export const probeReplica = Effect.fnUntraced(function* (
  port: number,
  check: NonNullable<ServiceRecord["healthCheck"]>,
  replica: { readonly id: string; readonly vmId: string; readonly ip: string | null },
) {
  if (replica.ip === null)
    return yield* Effect.fail(
      refuse(`replica ${replica.id} has no address, so it cannot be probed`, REFUSAL_FIX),
    );
  const send = yield* makeAgentTransport(replica.vmId);
  const probe = {
    op: "replica.health" as const,
    replicaId: replica.id,
    address: replica.ip,
    port,
    path: check.path,
  };
  let answer = yield* send(probe);
  for (let attempt = 1; !answer.ok && attempt < check.threshold; attempt++) {
    yield* Effect.sleep(Duration.seconds(check.intervalSeconds));
    answer = yield* send(probe);
  }
  if (!answer.ok)
    return yield* Effect.fail(
      refuse(
        `replica ${replica.id} did not answer its health check ${check.path} on port ${port}: ${answer.cause}`,
        "Check that the service serves its health path, then try again",
      ),
    );
});

// shiftTraffic: a service that is not exposed has no traffic to move. An exposed service's custom domains are routed to its
// replicas by the edges (deploy/traffic.ts); a refusal there fails the step, and the deploy rolls back.
const shiftTrafficProgram = Effect.fnUntraced(function* (serviceId: string) {
  const store = yield* PanelStore;
  const service = yield* Effect.promise(() => store.services.get(serviceId));
  if (service?.exposed === true) yield* routeServiceTraffic(serviceId);
  yield* stopSupersededProgram(serviceId);
});

// Once traffic has moved, the replicas of the release that was live are stopped: the new release serves, and the old copies
// are only leftovers. A stop the VM refuses is a warning, not a failure: the rollback of this step would stop the new replicas
// while the edges still point at them.
const stopSupersededProgram = Effect.fnUntraced(function* (serviceId: string) {
  const store = yield* PanelStore;
  const rows = yield* ReplicaRows;
  const releases = yield* Effect.promise(() => store.releases.list(serviceId));
  const live = new Set(
    releases.filter((release) => release.status === "live").map((release) => release.id),
  );
  const stoppedOn = new Set<string>();
  for (const replica of yield* rows.loaded) {
    if (replica.serviceId !== serviceId || !live.has(replica.releaseId)) continue;
    const send = yield* makeAgentTransport(replica.vmId);
    const stopped = yield* send({ op: "replica.stop", replicaId: replica.id });
    if (!stopped.ok && !NOT_RUNNING.test(stopped.cause)) {
      yield* Effect.logWarning(
        `replica.stop of ${replica.id} (superseded release) was refused by VM ${replica.vmId}: ${stopped.cause}. It stays registered; stop it by hand`,
      );
      continue;
    }
    yield* rows.setStatus(replica.id, "stopped");
    stoppedOn.add(replica.vmId);
  }
  // The stopped replicas leave the rulesets of their VMs (FR-004). A refused apply is a warning, like the stop itself: the
  // VM keeps its previous ruleset, which still names the replicas that were stopped.
  const refused = yield* applyVmFirewalls([...stoppedOn]).pipe(
    Effect.match({ onFailure: (error) => error, onSuccess: () => undefined }),
  );
  if (refused !== undefined)
    yield* Effect.logWarning(
      `the firewall of a VM was not updated after the superseded release stopped: ${refused.cause}`,
    );
  yield* publishAddressSets([...stoppedOn]);
});

// rollback: the replicas of the deploying release are stopped, and marked stopped. A replica the VM does not run is already
// stopped. A refusal stops the rollback with its cause, so no replica is left running unnoticed.
const rollbackProgram = Effect.fnUntraced(function* (serviceId: string) {
  const rows = yield* ReplicaRows;
  const stoppedOn = new Set<string>();
  for (const replica of yield* deployingReplicas(serviceId)) {
    const send = yield* makeAgentTransport(replica.vmId);
    const stopped = yield* send({ op: "replica.stop", replicaId: replica.id });
    if (!stopped.ok && !NOT_RUNNING.test(stopped.cause))
      return yield* Effect.fail(
        refuse(
          `replica.stop of ${replica.id} was refused by VM ${replica.vmId}: ${stopped.cause}`,
          REFUSAL_FIX,
        ),
      );
    yield* rows.setStatus(replica.id, "stopped");
    stoppedOn.add(replica.vmId);
  }
  // The rolled-back replicas leave their VMs' rulesets (FR-004); a refused apply fails the rollback with its cause.
  yield* applyVmFirewalls([...stoppedOn]);
  yield* publishAddressSets([...stoppedOn]);
  // An edge may have taken the new routes before another refused them (bug rollback-keeps-new-route): the edges get the routes
  // again, now of the live release (the rolled-back replicas are stopped). An edge that refuses still serves the live release,
  // so its refusal is logged and the rollback stands.
  const store = yield* PanelStore;
  const service = yield* Effect.promise(() => store.services.get(serviceId));
  if (service?.exposed === true)
    yield* routeServiceTraffic(serviceId).pipe(
      Effect.catch((conflict) =>
        Effect.logWarning(
          `rollback of ${serviceId}: the edges were not reloaded: ${conflict.cause}`,
        ),
      ),
    );
});

export const replicaDriverWith = (context: Context.Context<ReplicaServices>): ReplicaDriver => {
  // Runs one step's program against the wired services: its failure is the step's refusal, with its cause and fix.
  const run = <A>(program: Effect.Effect<A, Step, ReplicaServices>): Promise<StepOutcome> =>
    Effect.runPromise(
      program.pipe(
        Effect.provideContext(context),
        Effect.map((): { readonly ok: true } => ({ ok: true })),
        Effect.catch((error: Step) =>
          Effect.succeed({ ok: false as const, cause: error.cause, fix: error.fix }),
        ),
      ),
    );
  return {
    ...unconfiguredReplicaDriver,
    scaleNew: (serviceId, imageDigest, actions) =>
      run(scaleNewProgram(serviceId, imageDigest, actions)),
    awaitHealth: (serviceId) => run(awaitHealthProgram(serviceId)),
    shiftTraffic: (serviceId) => run(shiftTrafficProgram(serviceId)),
    rollback: (serviceId) => run(rollbackProgram(serviceId)),
  };
};
