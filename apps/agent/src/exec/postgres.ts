// Quadlet unit and pgBackRest config for one managed Postgres instance (T067, ADR-014, ADR-029, ADR-030). It runs under crun,
// the `trusted` level, which is allowed only for platform-managed databases. It keeps the hardening that does not depend on
// the runtime: no Docker socket, user namespace remap, and capabilities dropped to the minimum Postgres needs. It does not
// set NoNewPrivileges (see the comment in renderPostgresUnit).
// Values come from a validated db.create operation and are checked again here; nothing is shell-escaped.
import {
  CONTAINER_USERNS,
  type DbCreateOperation,
  databaseUnitOf,
  SECRETS_ROOT,
} from "@scalia/contracts";
import { batchMiB } from "@/exec/wal-queue";

// Under agent-exec's own state, beside the restores. One directory per instance holds its pgBackRest config (no secret).
export const DATABASE_ROOT = "/var/lib/scalia-exec/databases";
export const STANZA = "main";
// The data directory of the PostgreSQL 18 image: the volume is mounted at /var/lib/postgresql, the image's PGDATA under it.
const PG_DATA = "/var/lib/postgresql/18/docker";
// Where pgBackRest queues the WAL it archives asynchronously (spec 005-database-backup-reliability, FR-015): the spool directory the image
// ships, owned by postgres, outside PGDATA and outside the data volume. It holds only the acknowledgements of segments already pushed, so
// losing it with the container is harmless: pgBackRest checks each segment again. A path in the data volume was tried and does not work:
// postgres cannot create a sibling of PGDATA there ("unable to create path: Permission denied", seen on the Magalu test VM).
export const SPOOL_PATH = "/var/spool/pgbackrest";

export type PostgresSpec = Omit<DbCreateOperation, "op" | "repo"> & {
  // False for a preview database with no backup repo: no WAL archiving and no pgBackRest config mount.
  readonly backups?: boolean;
};

const NO_LINE_BREAKS = /[\r\n\0]/;
// Same rule as the replica unit: repository@sha256:<64 hex>. Tags are refused.
const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// Capabilities Postgres needs to chown its data directory, bypass ownership checks on it, and
// switch to the postgres user and group. Everything else stays dropped.
export const POSTGRES_CAPABILITIES = [
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "SETUID",
  "SETGID",
] as const;

const refuse = (cause: string, fix: string): Error => new Error(`${cause}. Fix: ${fix}`);

export const configPathOf = (instance: string): string =>
  `${DATABASE_ROOT}/${instance}/pgbackrest.conf`;

const validateSpec = (spec: PostgresSpec): void => {
  for (const value of [spec.instance, spec.image, spec.network, spec.ip])
    if (NO_LINE_BREAKS.test(value))
      throw refuse("a value contains a line break", "remove the line break");
  if (!IPV4.test(spec.ip))
    throw refuse(
      `ip "${spec.ip}" is not an IPv4 address`,
      "pass the address allocated to this instance",
    );
  if (!PINNED_IMAGE.test(spec.image))
    throw refuse(
      "image is not pinned by digest",
      "use repository@sha256:<64 hex>, tags are refused",
    );
  if (spec.memoryMb < 16 || spec.pidsLimit < 16)
    throw refuse(
      "memory or pids limit is too small to run Postgres",
      "use at least 16 MB and 16 pids",
    );
};

export const renderPostgresUnit = (spec: PostgresSpec): string => {
  validateSpec(spec);
  const unit = databaseUnitOf(spec.instance);
  return [
    "[Unit]",
    `Description=Scalia managed database ${unit}`,
    "",
    "[Container]",
    `Image=${spec.image}`,
    `ContainerName=${unit}`,
    // WAL goes to the repo as it is written; %% is systemd's escape for the % pgBackRest's %p needs. A preview database without
    // backups runs the image's default command.
    ...(spec.backups === false
      ? []
      : [
          `Exec=postgres -c wal_level=replica -c archive_mode=on -c "archive_command=pgbackrest --stanza=${STANZA} archive-push %%p"`,
        ]),
    `Network=${spec.network}`,
    `IP=${spec.ip}`,
    `UserNS=${CONTAINER_USERNS}`,
    // crun, the platform's native runtime, not runsc: a database needs it (ADR-014). The app VM image ships crun only.
    "PodmanArgs=--runtime=crun",
    "DropCapability=ALL",
    ...POSTGRES_CAPABILITIES.map((cap) => `AddCapability=${cap}`),
    // No NoNewPrivileges: AppArmor's containers-default//&crun denies Postgres's inter-process signals (bug database-nnp-apparmor).
    `PidsLimit=${spec.pidsLimit}`,
    "Environment=POSTGRES_PASSWORD_FILE=/run/secrets/POSTGRES_PASSWORD",
    // idmap: the files are stored as the container sees them, so the next start opens them under whatever uid range UserNS=auto
    // gives it (bug database-restart-userns).
    `Volume=${unit}:/var/lib/postgresql:idmap`,
    // U: podman gives the files to the container's root at each start, so the image's scalia-pg wrapper can read them.
    `Volume=${SECRETS_ROOT}/${unit}:/run/secrets:ro,U`,
    ...(spec.backups === false
      ? []
      : [`Volume=${configPathOf(spec.instance)}:/etc/pgbackrest/pgbackrest.conf:ro`]),
    "",
    "[Service]",
    "Restart=always",
    // The memory limit is a systemd cgroup limit, as the replica unit's is: Quadlet's Memory key is refused by podman 4.9.3.
    `MemoryMax=${spec.memoryMb}M`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
};

// The pgBackRest config: every value but the secrets, which the image's wrapper exports from /run/secrets. Encryption is
// client side (aes-256-cbc with the project's passphrase). File logging is off: the container's log goes to the journal.
export type DatabaseRepo = NonNullable<DbCreateOperation["repo"]>;

// Small files are bundled (repo1-bundle): every file of the data directory used to be one S3 object sent by one process, so a
// 200 MB database took 319 s to back up and 158 s to restore on the Magalu store. Block incremental (repo1-block) stays off:
// it only helps differential and incremental backups, and it made the full restore about nine times slower in that measurement.
// Parallelism is per command (spec 005-database-backup-reliability, FR-003): a restore runs with the database stopped and uses
// every vCPU, a backup runs beside a serving database and uses half, never fewer than one. `cpus` comes from the caller (the
// VM's facts), so this stays a pure function of its inputs (FR-004). archive-push keeps the default of one process.
// WAL is archived asynchronously and its queue is capped (FR-015, FR-016): if the object store stays down, pgBackRest drops the queue
// past `queueMaxMiB` and tells Postgres it was archived, so pg_wal never fills and the database keeps serving. Point-in-time restore is
// then lost past that point until the next full backup, and the agent reports the drop (database-facts.ts) so the panel can alert.
export const renderPgbackrestConfig = (
  repo: DatabaseRepo,
  cpus: number,
  queueMaxMiB: number,
): string => {
  if (!Number.isInteger(cpus) || cpus < 1)
    throw refuse(
      `the vCPU count of the VM is ${cpus}, not a whole number of at least one`,
      "pass the number of processors the VM reports",
    );
  if (!Number.isInteger(queueMaxMiB) || queueMaxMiB < 1024)
    throw refuse(
      `the WAL queue cap is ${queueMaxMiB} MiB, not a whole number of MiB of at least 1 GiB`,
      "pass a cap from queueLimitMiB",
    );
  return [
    "[global]",
    "repo1-type=s3",
    `repo1-s3-bucket=${repo.bucket}`,
    `repo1-s3-endpoint=${repo.endpoint}`,
    `repo1-storage-port=${repo.port}`,
    `repo1-s3-region=${repo.region}`,
    `repo1-s3-uri-style=${repo.uriStyle}`,
    `repo1-path=${repo.path}`,
    "repo1-cipher-type=aes-256-cbc",
    "repo1-retention-full-type=count",
    "repo1-retention-full=2",
    "repo1-retention-diff=6",
    "repo1-bundle=y",
    "archive-async=y",
    `spool-path=${SPOOL_PATH}`,
    `archive-push-queue-max=${queueMaxMiB}MiB`,
    `archive-push-batch-size=${batchMiB(queueMaxMiB)}MiB`,
    "start-fast=y",
    "log-level-console=info",
    "log-level-file=off",
    "",
    "[global:backup]",
    `process-max=${Math.max(1, Math.floor(cpus / 2))}`,
    "",
    "[global:restore]",
    `process-max=${cpus}`,
    "",
    `[${STANZA}]`,
    `pg1-path=${PG_DATA}`,
    "pg1-user=postgres",
    "",
  ].join("\n");
};

// The repository of a config this module rendered, read back (spec 005-database-backup-reliability, FR-006). db.create is not kept,
// so a database created before a change to the renderer has only its pgbackrest.conf to say where its repository is; the start-up
// pass reads it here and renders it again. A file that is not one of ours (a value missing, a port or a style that makes no sense)
// is undefined, and the caller leaves it as it is.
export const parsePgbackrestRepo = (text: string): DatabaseRepo | undefined => {
  const values = new Map<string, string>();
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[") && line.endsWith("]")) section = line.slice(1, -1);
    else if (section === "global") {
      const at = line.indexOf("=");
      if (at > 0) values.set(line.slice(0, at), line.slice(at + 1));
    }
  }
  const bucket = values.get("repo1-s3-bucket");
  const endpoint = values.get("repo1-s3-endpoint");
  const region = values.get("repo1-s3-region");
  const path = values.get("repo1-path");
  const uriStyle = values.get("repo1-s3-uri-style");
  const port = Number(values.get("repo1-storage-port"));
  if (
    bucket === undefined ||
    endpoint === undefined ||
    region === undefined ||
    path === undefined ||
    (uriStyle !== "path" && uriStyle !== "host") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return undefined;
  return { endpoint, port, bucket, region, uriStyle, path };
};

// The WAL queue cap a config already holds, in MiB. The start-up pass keeps it: the cap was sized from the free space the first time, and
// a later pass must not move it every time the disk fills or empties.
export const parseQueueMaxMiB = (text: string): number | undefined => {
  const match = /^archive-push-queue-max=(\d+)MiB$/m.exec(text);
  const value = match?.[1] === undefined ? undefined : Number(match[1]);
  return value !== undefined && value >= 1024 ? value : undefined;
};

// pgBackRest inside the instance, as postgres, with the secrets exported by the wrapper. argv only.
export const pgbackrestIn = (instance: string, args: ReadonlyArray<string>): string[] => [
  "podman",
  "exec",
  databaseUnitOf(instance),
  "scalia-pg",
  "gosu",
  "postgres",
  "pgbackrest",
  `--stanza=${STANZA}`,
  ...args,
];
