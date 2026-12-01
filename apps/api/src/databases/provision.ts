// Managed database provisioning (T067, ADR-014, ADR-030). database.create records a database as "creating"; this program takes
// it from there to "ready" on a worker VM of its organization:
//   1. the placement: a ready worker with room for its size class, and a free address on its environment's pair (recorded once);
//   2. its secrets: the database password and the project's backup passphrase (project secrets, made once and kept, because a
//      restore needs the same passphrase), and the S3 credential of its storage connection;
//   3. on the VM: the pair bridge, the firewall (the address joins the pair set), secrets.deliver, image.pull, then db.create,
//      which answers once the first full backup is in the encrypted repo.
// A step the VM refuses fails the database ("failed") with its cause in the log. A preview database without a storage
// connection runs with no backups: its password is the only secret, and db.create sets up no pgBackRest.
import { Conflict, type DbCreateOperation, databaseUnitOf, NoCapacity } from "@scalia/contracts";
import { sealForVm } from "@scalia/delivery";
import { classLimits, type ResourceClassName } from "@scalia/domain";
import { Effect, Schedule } from "effect";
import { makeAgentTransport } from "@/agent/transport";
import { DatabaseRows } from "@/databases/database-rows";
import { ReplicaRows } from "@/deploy/replica-rows";
import { environmentPair, freeHost, slotsOf } from "@/deploy/replica-start";
import { applyVmFirewall } from "@/deploy/vm-firewall";
import { PAIR_BRIDGE_MTU } from "@/network/pair-bridge";
import type { SecretKeys } from "@/rpc/handlers";
import { type Scope, type Store, secretBinding } from "@/rpc/store";
import { place } from "@/scheduler/schedule";
import { openCurrent } from "@/secrets/stored";
import { createSecretVersion } from "@/secrets/versions";
import { readS3Credential } from "@/storage/secret-probe";

export type ProvisionPorts = {
  readonly store: Store;
  readonly keys: SecretKeys;
  // The VM's registered delivery key (vm.delivery_public_key), or null when it has none.
  readonly deliveryKeyOf: (vmId: string) => Effect.Effect<string | null>;
  // The Scalia Postgres image, pinned by digest (SCALIA_POSTGRES_IMAGE); undefined when not configured.
  readonly image: string | undefined;
};

const refuse = (cause: string, fix: string): Conflict => new Conflict({ cause, fix });
const REFUSAL_FIX =
  "Read the cause from the VM, fix it, then delete the database and create it again";
// The postgres user of the image. The secret files are given to the container's root at start anyway (the unit's :U mount).
const POSTGRES_UID = 999;
// Postgres runs a process per connection, so it gets more tasks than a replica's floor.
const PIDS_LIMIT = 512;
export const BACKUP_CIPHER_SECRET = "SCALIA_BACKUP_CIPHER_PASS";
export const passwordSecretOf = (databaseId: string): string =>
  `SCALIA_DB_${databaseId.replaceAll("-", "").toUpperCase()}_PASSWORD`;

const randomSecret = (): string =>
  crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });

const onHost = <A>(call: () => Promise<A>, what: string, fix: string) =>
  Effect.tryPromise({
    try: call,
    catch: (error) =>
      refuse(`${what}: ${error instanceof Error ? error.message : String(error)}`, fix),
  });

// A platform secret in the project's scope: the stored value when there is one, else a new random value stored now.
const projectSecret = (ports: ProvisionPorts, projectId: string, name: string) =>
  Effect.gen(function* () {
    const scope: Scope = { scopeType: "project", scopeId: projectId };
    const key = yield* onHost(
      () => ports.keys.dataKey(scope),
      "the project's data key",
      REFUSAL_FIX,
    );
    if (!key.ok) return yield* Effect.fail(refuse(key.cause, key.fix));
    const existing = yield* onHost(
      () => ports.store.secrets.get(scope, name),
      `reading ${name}`,
      REFUSAL_FIX,
    );
    if (existing !== undefined && !existing.deleted && existing.versions.length > 0)
      return new TextDecoder().decode(
        yield* onHost(() => openCurrent(existing, key.key), `opening ${name}`, REFUSAL_FIX),
      );
    const value = randomSecret();
    const previous = existing?.versions ?? [];
    const version = yield* onHost(
      () =>
        createSecretVersion(
          previous,
          key.key,
          new TextEncoder().encode(value),
          secretBinding(scope, name),
        ),
      `sealing ${name}`,
      REFUSAL_FIX,
    );
    yield* onHost(
      () =>
        ports.store.secrets.put({
          ...scope,
          name,
          deleted: false,
          versions: [...previous, version],
        }),
      `storing ${name}`,
      REFUSAL_FIX,
    );
    return value;
  });

// host[:port] of an endpoint URL; https is the default port. Path style unless the endpoint is AWS, which prefers host style.
export const repoEndpointOf = (endpoint: string) => {
  const url = new URL(endpoint.includes("://") ? endpoint : `https://${endpoint}`);
  return {
    endpoint: url.hostname,
    port: url.port === "" ? 443 : Number(url.port),
    uriStyle: url.hostname.endsWith("amazonaws.com") ? ("host" as const) : ("path" as const),
  };
};

const placeDatabase = Effect.fnUntraced(function* (orgId: string, memoryMb: number, cpu: number) {
  const rows = yield* ReplicaRows;
  const ready = (yield* rows.workersOf(orgId)).filter(
    (worker) => worker.state === "ready" && worker.roles.includes("worker"),
  );
  if (ready.length === 0)
    return yield* Effect.fail(
      new NoCapacity({
        cause:
          "no worker VM of this organization is in the ready state, so the database cannot be placed",
        fix: "Register a worker VM and wait until it reports ready, then create the database again",
      }),
    );
  const loaded = yield* rows.loaded;
  const choice = place(slotsOf(ready, loaded), {
    replicas: 1,
    memMb: memoryMb,
    cpu,
    needsKvm: false,
    usedVmIds: [],
  });
  if (!choice.ok)
    return yield* Effect.fail(new NoCapacity({ cause: choice.cause, fix: choice.fix }));
  const [vmId] = choice.vmIds;
  if (vmId === undefined)
    return yield* Effect.fail(
      new NoCapacity({ cause: "the scheduler chose no VM", fix: "Check the worker VMs" }),
    );
  return { vmId, loaded };
});

export const provisionDatabase = Effect.fnUntraced(function* (
  ports: ProvisionPorts,
  databaseId: string,
) {
  const { store } = ports;
  const read = <A>(call: () => Promise<A | undefined>, what: string) =>
    onHost(call, `reading ${what}`, REFUSAL_FIX).pipe(
      Effect.flatMap((value) =>
        value === undefined
          ? Effect.fail(refuse(`${what} of database ${databaseId} is not recorded`, REFUSAL_FIX))
          : Effect.succeed(value),
      ),
    );
  const record = yield* read(() => store.databases.get(databaseId), "the database");
  if (record.status !== "creating") return;
  if (ports.image === undefined)
    return yield* Effect.fail(
      refuse(
        "no Postgres image is configured, so no database can be created",
        "Set SCALIA_POSTGRES_IMAGE to the Scalia Postgres image by digest (images/postgres), restart the panel, then create the database again",
      ),
    );
  const storageId = record.storageId;
  const environment = yield* read(() => store.environments.get(record.envId), "the environment");
  // database.create accepts no storage only in a preview environment; anything else without one is refused here too.
  if (storageId === null && environment.kind !== "preview")
    return yield* Effect.fail(
      refuse(
        `database ${databaseId} is outside a preview environment and has no storage connection for its backups.`,
        "Delete it and create it again with --storage <connection>",
      ),
    );
  const project = yield* read(() => store.projects.get(environment.projectId), "the project");
  const org = yield* read(() => store.orgs.get(project.orgId), "the organization");
  const storage =
    storageId === null
      ? undefined
      : yield* read(() => store.storage.get(storageId), "the storage connection");
  // Invariant: database.create stored a size class from DATABASE_SIZE_CLASSES (databases/create.ts), all named classes.
  const limits = classLimits(record.sizeClass as ResourceClassName);
  if (!limits.ok) return yield* Effect.fail(refuse(limits.error.cause, limits.error.fix));

  // The placement is recorded once: a retry finds the VM and the address the first run chose.
  const rows = yield* DatabaseRows;
  const replicaRows = yield* ReplicaRows;
  const placed = yield* rows.placement(databaseId);
  let vmId = placed?.vmId ?? null;
  let ip = placed?.ip ?? null;
  if (vmId === null || ip === null) {
    const chosen = yield* placeDatabase(
      project.orgId,
      limits.value.memoryMb,
      limits.value.cpuMillicores,
    );
    const pair = yield* environmentPair(
      project.orgId,
      chosen.vmId,
      record.envId,
      `database ${databaseId}`,
    );
    const used = new Set([
      ...chosen.loaded.flatMap((replica) =>
        replica.vmId === chosen.vmId && replica.ip !== null ? [replica.ip] : [],
      ),
      ...(yield* replicaRows.reservedIps(chosen.vmId)),
    ]);
    const host = freeHost(pair.subnet, used);
    if (!host.ok) return yield* Effect.fail(refuse(host.cause, host.fix));
    vmId = chosen.vmId;
    ip = host.value.ip;
    yield* rows.place(databaseId, vmId, ip);
  }
  const pair = yield* environmentPair(project.orgId, vmId, record.envId, `database ${databaseId}`);

  const password = yield* projectSecret(ports, project.id, passwordSecretOf(databaseId));
  // The backup secrets and repo exist only with a storage connection; a preview database without one has its password only.
  const backup =
    storage === undefined
      ? undefined
      : {
          credential: yield* onHost(
            () =>
              readS3Credential(
                store,
                ports.keys,
                project.orgId,
                storage.connection.credentialSecretName,
              ),
            "the storage credential",
            "Fix the organization secret named by the storage connection, then create the database again",
          ),
          cipher: yield* projectSecret(ports, project.id, BACKUP_CIPHER_SECRET),
          repo: {
            ...repoEndpointOf(storage.connection.endpoint),
            bucket: storage.connection.bucket,
            region: storage.connection.region,
            path: `/${[storage.connection.prefix.replace(/^\/+|\/+$/g, ""), org.slug, project.slug, environment.name, databaseId].filter((part) => part !== "").join("/")}`,
          },
        };
  const deliveryKey = yield* ports.deliveryKeyOf(vmId);
  if (deliveryKey === null)
    return yield* Effect.fail(
      refuse(
        `VM ${vmId} has no delivery key, so the database's secrets cannot be sealed for it`,
        "Register the VM again so it records its delivery key, then create the database again",
      ),
    );
  const bundle = yield* onHost(
    () =>
      sealForVm(deliveryKey, [
        { name: "POSTGRES_PASSWORD", version: 1, value: password },
        ...(backup === undefined
          ? []
          : [
              { name: "PGBACKREST_REPO1_S3_KEY", version: 1, value: backup.credential.accessKeyId },
              {
                name: "PGBACKREST_REPO1_S3_KEY_SECRET",
                version: 1,
                value: backup.credential.secretAccessKey,
              },
              { name: "PGBACKREST_REPO1_CIPHER_PASS", version: 1, value: backup.cipher },
            ]),
      ]),
    "sealing the database's secrets for its VM",
    REFUSAL_FIX,
  );

  const operation: DbCreateOperation = {
    op: "db.create",
    instance: databaseId,
    image: ports.image,
    network: pair.bridge,
    ip,
    memoryMb: limits.value.memoryMb,
    pidsLimit: PIDS_LIMIT,
    ...(backup === undefined ? {} : { repo: backup.repo }),
  };

  const send = yield* makeAgentTransport(vmId);
  const step = (what: string, reply: { readonly ok: boolean; readonly cause?: string }) =>
    reply.ok
      ? Effect.void
      : Effect.fail(
          refuse(`${what} was refused by VM ${vmId}: ${reply.cause ?? "no cause"}`, REFUSAL_FIX),
        );
  yield* step(
    `bridge.apply of ${pair.bridge}`,
    yield* send({
      op: "bridge.apply",
      name: pair.bridge,
      address: pair.gateway,
      mtu: PAIR_BRIDGE_MTU,
    }),
  );
  yield* applyVmFirewall(vmId);
  const unit = databaseUnitOf(databaseId);
  yield* step(
    `secrets.deliver of ${unit}`,
    yield* send({ op: "secrets.deliver", unit, uid: POSTGRES_UID, bundle }),
  );
  yield* step(
    `image.pull of ${ports.image}`,
    yield* send({ op: "image.pull", reference: ports.image }),
  );
  yield* step(`db.create of ${unit}`, yield* send(operation));
  yield* rows.setStatus(databaseId, "ready");
});

// The provisioning loop, forked at start: every database still "creating" is provisioned, one at a time. A failure marks it
// "failed" and logs the cause and the fix; the loop goes on.
export const runDatabaseProvisioning = (
  ports: ProvisionPorts,
  every = Schedule.spaced("15 seconds"),
) =>
  Effect.gen(function* () {
    const rows = yield* DatabaseRows;
    for (const id of yield* rows.pending)
      yield* provisionDatabase(ports, id).pipe(
        Effect.catch((failure) =>
          rows
            .setStatus(id, "failed")
            .pipe(
              Effect.andThen(
                Effect.logWarning(`database ${id} failed: ${failure.cause}. Fix: ${failure.fix}`),
              ),
            ),
        ),
      );
  }).pipe(Effect.repeat(every), Effect.asVoid);
