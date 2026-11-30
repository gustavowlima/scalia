// Quadlet unit and pgBackRest config for one managed Postgres instance (T067, ADR-014, ADR-029, ADR-030). It runs under crun,
// the `trusted` level, which is allowed only for platform-managed databases. It keeps the hardening that does not depend on
// the runtime: no privilege, no Docker socket, user namespace remap, and capabilities dropped to the minimum Postgres needs.
// Values come from a validated db.create operation and are checked again here; nothing is shell-escaped.
import {
  CONTAINER_USERNS,
  type DbCreateOperation,
  databaseUnitOf,
  SECRETS_ROOT,
} from "@scalia/contracts";

// Under agent-exec's own state, beside the restores. One directory per instance holds its pgBackRest config (no secret).
export const DATABASE_ROOT = "/var/lib/scalia-exec/databases";
export const STANZA = "main";
// The data directory of the PostgreSQL 18 image: the volume is mounted at /var/lib/postgresql, the image's PGDATA under it.
const PG_DATA = "/var/lib/postgresql/18/docker";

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
    // No NoNewPrivileges: with no_new_privs the container runs under the stacked AppArmor label containers-default//&crun, whose
    // profile denies the signals between Postgres processes, so Postgres hangs on AppArmor hosts (bug database-nnp-apparmor).
    // The container still starts as root with only the capabilities above, in its own user namespace, and gosu drops to postgres.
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

export const renderPgbackrestConfig = (repo: DatabaseRepo): string =>
  [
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
    "start-fast=y",
    "log-level-console=info",
    "log-level-file=off",
    "",
    `[${STANZA}]`,
    `pg1-path=${PG_DATA}`,
    "pg1-user=postgres",
    "",
  ].join("\n");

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
