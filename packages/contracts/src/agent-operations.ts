import { Schema } from "effect";

// The closed list of operations the panel may ask an agent to run (ADR-007). One wire contract for both sides: the
// agent decodes every request with it, and the API builds its requests from the same types, so the two cannot drift.

const NUL = String.fromCharCode(0);
const noNul = Schema.makeFilter<string>((text) => !text.includes(NUL));

// The OS and image digest: sha256 and 64 lowercase hex characters. agent.ts re-exports it, so both sides use one pattern.
export const OS_DIGEST = /^sha256:[0-9a-f]{64}$/;
const DigestRef = Schema.String.check(Schema.isPattern(OS_DIGEST));
// A replica id is the panel's id: a UUID or a UUIDv7 string. Refused by the agent when it is not a single path segment.
const ReplicaId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,64}$/), noNul);

// Make-before-break, first half: start the replica's copy on this VM. The agent refuses when the digest is not in its
// image store, when the signature check (cosign by digest, FR-037) fails, or when the replica already runs here.
export const ReplicaStartOperation = Schema.Struct({
  op: Schema.Literal("replica.start"),
  replicaId: ReplicaId,
  imageDigest: DigestRef,
  desiredVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type ReplicaStartOperation = typeof ReplicaStartOperation.Type;

// Make-before-break, second half: stop the source copy once the target copy reports running. The agent refuses when the
// replica does not run on this VM, so a retry after success is an explicit refusal, not a silent no-op.
export const ReplicaStopOperation = Schema.Struct({
  op: Schema.Literal("replica.stop"),
  replicaId: ReplicaId,
});
export type ReplicaStopOperation = typeof ReplicaStopOperation.Type;

// Decommission: erase the VM's state disk. The agent refuses while any replica runs on the VM or while the VM's
// certificate is still valid (the panel revokes it first), and refuses without the exact confirm word.
export const DiskWipeOperation = Schema.Struct({
  op: Schema.Literal("disk.wipe"),
  confirm: Schema.Literal("erase-state-disk"),
});
export type DiskWipeOperation = typeof DiskWipeOperation.Type;

// The sealed vault's one provisioning (ADR-019, spike D6). The operator names the backend and the agent writes it to the
// vault record. "luks" makes the LUKS state volume, keyed to the TPM; it needs a usable TPM. "tpm2" seals the copies to the
// TPM with no volume, and needs a usable TPM. "file" keeps 0400 files on the root disk, so it is taken only with its confirm
// word. "none" records that the VM has no vault: no volume and no copies, and every vault operation is refused. The agent
// refuses a second provisioning that names another backend; the same option again is answered with the record.
export const VaultProvisionOperation = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("vault.provision"),
    option: Schema.Literals(["luks", "tpm2", "none"]),
  }),
  Schema.Struct({
    op: Schema.Literal("vault.provision"),
    option: Schema.Literal("file"),
    confirm: Schema.Literal("root-disk-file-vault"),
  }),
]);
export type VaultProvisionOperation = typeof VaultProvisionOperation.Type;

// The VM operations of the panel's lifecycle (vms/actions.ts), as one union.
export const VmOperation = Schema.Union([
  ReplicaStartOperation,
  ReplicaStopOperation,
  DiskWipeOperation,
]);
export type VmOperation = typeof VmOperation.Type;

// Unit names are the quadlet unit names: lowercase letters, digits and dashes. No shell metacharacter,
// space, slash or line break can match, so a name cannot change the argv it is placed in.
const UnitName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/));
// A quadlet unit as the replica renderer writes it: a [Unit] section followed by a [Container] section.
const QuadletContents = Schema.String.check(
  Schema.isPattern(/^\[Unit\]\n[\s\S]*\n\[Container\]\n[\s\S]*$/),
  noNul,
);
// An nftables ruleset as the API renderer writes it: an optional delete line, then the inet scalia table.
const NftRuleset = Schema.String.check(
  Schema.isPattern(/^(delete table inet scalia\n)?table inet scalia \{/),
  noNul,
);

const QuadletApply = Schema.Struct({
  op: Schema.Literal("quadlet.apply"),
  unit: UnitName,
  contents: QuadletContents,
});
const NftablesApply = Schema.Struct({ op: Schema.Literal("nftables.apply"), ruleset: NftRuleset });
// A WireGuard config as the API renderer writes it. wg syncconf rejects Address and MTU, so the agent strips them
// from the file and applies them with ip; the schema requires both to be present.
const WgAddress = /^Address = ([0-9a-fA-F.:/]+)$/m;
const WgMtu = /^MTU = (\d{3,5})$/m;
// The config never carries the private key: the agent adds it from its sealed copy (ADR-023), so a config that
// names one is refused rather than applied.
const WgConfig = Schema.String.check(
  Schema.isPattern(/^\[Interface\]\n/),
  noNul,
  Schema.makeFilter((text: string) => WgAddress.test(text) && WgMtu.test(text)),
  Schema.makeFilter((text: string) => !/^PrivateKey\s*=/m.test(text)),
);
const WireguardApply = Schema.Struct({ op: Schema.Literal("wireguard.apply"), config: WgConfig });
const CaddyReload = Schema.Struct({
  op: Schema.Literal("caddy.reload"),
  config: Schema.Record(Schema.String, Schema.Unknown),
});
const ServiceStart = Schema.Struct({ op: Schema.Literal("service.start"), unit: UnitName });
const ServiceStop = Schema.Struct({ op: Schema.Literal("service.stop"), unit: UnitName });

// Point-in-time restore (T068) of a managed database (db.create): the restore runs in the database's own image, into a new
// volume named for the restore, with the source's pgBackRest config and secrets. pitr.start runs the restored copy with no network
// and no WAL archiving, pitr.check passes once it is promoted, pitr.switch makes it the database (the unit is pointed at the
// restored volume and restarted, then a full backup is taken), and pitr.discard removes the copy. Every field that reaches an argv
// is pinned by pattern: instance and source are UUIDs, and the point in time is an ISO 8601 instant in UTC (pgBackRest reads a
// target without a zone as local time).
const InstanceId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
);
const PointInTime = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/));
const PitrRestore = Schema.Struct({
  op: Schema.Literal("pitr.restore"),
  instance: InstanceId,
  source: InstanceId,
  pointInTime: PointInTime,
});
const PitrStart = Schema.Struct({
  op: Schema.Literal("pitr.start"),
  instance: InstanceId,
  source: InstanceId,
});
const PitrCheck = Schema.Struct({ op: Schema.Literal("pitr.check"), instance: InstanceId });
const PitrStop = Schema.Struct({ op: Schema.Literal("pitr.stop"), instance: InstanceId });
const PitrDiscard = Schema.Struct({ op: Schema.Literal("pitr.discard"), instance: InstanceId });
const PitrSwitch = Schema.Struct({
  op: Schema.Literal("pitr.switch"),
  instance: InstanceId,
  source: InstanceId,
});

// Per-project bridge (T050). The name is scalia- and 8 hex characters: 15 characters, the interface name limit.
const BridgeName = Schema.String.check(Schema.isPattern(/^scalia-[0-9a-f]{8}$/));
const Cidr = Schema.String.check(Schema.isPattern(/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/));
const BridgeMtu = Schema.Int.check(Schema.isBetween({ minimum: 576, maximum: 9000 }));
const BridgeApply = Schema.Struct({
  op: Schema.Literal("bridge.apply"),
  name: BridgeName,
  address: Cidr,
  mtu: BridgeMtu,
});

// A host of a certificate: a DNS name, or a wildcard whose first label is *. The agent names its files from it (certificate-install.ts).
const Host = Schema.String.check(
  Schema.isPattern(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
  noNul,
);
// A sealed value as packages/delivery seals it: AES-256-GCM, base64 ciphertext and nonce.
const SealedValue = Schema.Struct({ ciphertext: Schema.String, nonce: Schema.String });
// A delivery bundle as packages/delivery's deliverToVm seals it for one edge's delivery key. The panel's DeliveryBundle type
// has this shape, so it is sent as it is; the bundle carries no field the agent does not open.
const DeliveryBundleWire = Schema.Struct({
  v: Schema.Literal(1),
  ephemeralPublicKey: Schema.String,
  items: Schema.Array(SealedValue),
});
// Installs one host's certificate and key on this edge (ADR-010, ADR-025). The bundle's items are tls-cert:<host> and
// tls-key:<host>, both at this version. The agent refuses when this VM has no delivery key, when a value does not open, when
// the certificate does not parse or the key does not belong to it, and when Caddy refuses the reload.
const CertificateInstall = Schema.Struct({
  op: Schema.Literal("certificate.install"),
  host: Host,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  bundle: DeliveryBundleWire,
});
export type CertificateInstallOperation = typeof CertificateInstall.Type;

// Delivers a replica's secrets (ADR-019, T056): the panel seals the service's current secret values to this VM's delivery key;
// the agent opens them, seals them into its local vault (so a reboot restores them without the panel) and writes them as files
// owned by `uid` under SECRETS_ROOT/<unit>, which the replica's unit mounts read-only at /run/secrets.
const SecretsDeliver = Schema.Struct({
  op: Schema.Literal("secrets.deliver"),
  unit: ReplicaId,
  uid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  bundle: DeliveryBundleWire,
});
export type SecretsDeliverOperation = typeof SecretsDeliver.Type;

// Probes one replica once, from the VM, at its address on the pair bridge: the agent answers with the probe's result only.
// The path is a plain URL path (no query, no shell character); the address is an IPv4 address without a scheme.
const ProbeAddress = Schema.String.check(Schema.isPattern(/^(\d{1,3}\.){3}\d{1,3}$/));
const ProbePort = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }));
const ProbePath = Schema.String.check(Schema.isPattern(/^\/[A-Za-z0-9._~/-]{0,200}$/));
export const ReplicaHealthOperation = Schema.Struct({
  op: Schema.Literal("replica.health"),
  replicaId: ReplicaId,
  address: ProbeAddress,
  port: ProbePort,
  path: ProbePath,
});
export type ReplicaHealthOperation = typeof ReplicaHealthOperation.Type;

// Pulls one image into the VM's podman store, by digest. The agent only pulls it: replica.start verifies its signature there.
const ImageReference = Schema.String.check(
  Schema.isPattern(/^[a-z0-9.-]+(:[0-9]+)?(\/[a-z0-9._-]+)+@sha256:[a-f0-9]{64}$/),
);
const ImagePull = Schema.Struct({
  op: Schema.Literal("image.pull"),
  reference: ImageReference,
});

// Managed Postgres (T067, ADR-014, ADR-030). db.create runs one instance as the unit scalia-db-<instance> under crun (the
// trusted level), with its data in the volume of the same name, and sets up pgBackRest: client-side cipher, repo at
// <bucket>/<path> where path is /org/project/environment/resource. The secrets (POSTGRES_PASSWORD, PGBACKREST_REPO1_S3_KEY,
// PGBACKREST_REPO1_S3_KEY_SECRET, PGBACKREST_REPO1_CIPHER_PASS) arrive first with secrets.deliver for unit
// scalia-db-<instance>; db.create refuses without them. db.backupCheck runs pgBackRest's check (WAL archive and repo reachable).
export const DATABASE_SECRET_NAMES = [
  "POSTGRES_PASSWORD",
  "PGBACKREST_REPO1_S3_KEY",
  "PGBACKREST_REPO1_S3_KEY_SECRET",
  "PGBACKREST_REPO1_CIPHER_PASS",
] as const;
// The unit prefix tells a database unit from a replica: the agent's replica list leaves these out.
export const DATABASE_UNIT_PREFIX = "scalia-db-";
export const databaseUnitOf = (instance: string): string => `${DATABASE_UNIT_PREFIX}${instance}`;
const DbRepo = Schema.Struct({
  endpoint: Schema.String.check(Schema.isPattern(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/)),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  bucket: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)),
  region: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,32}$/)),
  uriStyle: Schema.Literals(["path", "host"]),
  path: Schema.String.check(Schema.isPattern(/^(\/[A-Za-z0-9_-]{1,64}){1,8}$/)),
});
export const DbCreateOperation = Schema.Struct({
  op: Schema.Literal("db.create"),
  instance: InstanceId,
  image: ImageReference,
  network: UnitName,
  ip: ProbeAddress,
  memoryMb: Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 1048576 })),
  pidsLimit: Schema.Int.check(Schema.isBetween({ minimum: 64, maximum: 65536 })),
  // Absent for a preview database with no backups: no pgBackRest, no WAL archiving, and only POSTGRES_PASSWORD is delivered.
  repo: Schema.optionalKey(DbRepo),
});
export type DbCreateOperation = typeof DbCreateOperation.Type;
const DbBackupCheck = Schema.Struct({ op: Schema.Literal("db.backupCheck"), instance: InstanceId });
// Removes a managed database from its VM (spec database-delete, FR-002): the unit, its data volume, its pgBackRest directory and
// its secrets. The backups in the storage stay. The confirmation is a literal, like disk.wipe's, so it is never sent by accident.
export const DbDeleteOperation = Schema.Struct({
  op: Schema.Literal("db.delete"),
  instance: InstanceId,
  confirm: Schema.Literal("delete-database"),
});
export type DbDeleteOperation = typeof DbDeleteOperation.Type;

export const AgentOperation = Schema.Union([
  QuadletApply,
  NftablesApply,
  WireguardApply,
  CaddyReload,
  ServiceStart,
  ServiceStop,
  PitrRestore,
  PitrStart,
  PitrCheck,
  PitrStop,
  PitrDiscard,
  PitrSwitch,
  BridgeApply,
  ImagePull,
  ReplicaHealthOperation,
  ReplicaStartOperation,
  ReplicaStopOperation,
  DiskWipeOperation,
  VaultProvisionOperation,
  CertificateInstall,
  SecretsDeliver,
  DbCreateOperation,
  DbBackupCheck,
  DbDeleteOperation,
]);
export type AgentOperation = typeof AgentOperation.Type;

// The WireGuard operation, as the API sends it (the config is built by apps/api/src/network/wireguard.ts).
export type WireguardOperation = Extract<AgentOperation, { readonly op: "wireguard.apply" }>;

// The operations of a point-in-time restore: what the API's restore driver sends.
export type RestoreOperation = Extract<
  AgentOperation,
  {
    readonly op: "pitr.restore" | "pitr.start" | "pitr.check" | "pitr.discard" | "pitr.switch";
  }
>;

// The closed list, in the order the union declares it. Kept beside the union so a new member is added in one place.
export const OPERATION_NAMES = [
  "quadlet.apply",
  "nftables.apply",
  "wireguard.apply",
  "caddy.reload",
  "service.start",
  "service.stop",
  "pitr.restore",
  "pitr.start",
  "pitr.check",
  "pitr.stop",
  "pitr.discard",
  "pitr.switch",
  "bridge.apply",
  "image.pull",
  "replica.health",
  "replica.start",
  "replica.stop",
  "disk.wipe",
  "vault.provision",
  "certificate.install",
  "secrets.deliver",
  "db.create",
  "db.backupCheck",
  "db.delete",
] as const;
