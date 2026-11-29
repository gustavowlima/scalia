// Quadlet unit for one managed Postgres instance (ADR-014, ADR-029). It runs under runc, the
// `trusted` level, which is allowed only for platform-managed databases. It keeps the hardening
// that does not depend on the runtime: no privilege, no Docker socket, user namespace remap, and
// capabilities dropped to the minimum Postgres needs. Values are validated, never shell-escaped.

export type PostgresSpec = {
  readonly name: string;
  readonly image: string;
  readonly network: string;
  readonly ip: string;
  readonly memoryMb: number;
  readonly pidsLimit: number;
  readonly dataVolume: string;
};

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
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

const validateSpec = (spec: PostgresSpec): void => {
  if (!NAME.test(spec.name))
    throw refuse(
      `name "${spec.name}" does not match the unit name pattern`,
      "use lowercase letters, digits and dashes, up to 63 characters",
    );
  if (!NAME.test(spec.dataVolume))
    throw refuse(
      `dataVolume "${spec.dataVolume}" does not match the name pattern`,
      "use the instance's own volume name",
    );
  if (!NAME.test(spec.network))
    throw refuse(
      `network "${spec.network}" does not match the name pattern`,
      "use the project network's name",
    );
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
  for (const value of [spec.name, spec.image, spec.network, spec.ip, spec.dataVolume]) {
    if (NO_LINE_BREAKS.test(value))
      throw refuse("a value contains a line break", "remove the line break");
  }
};

export const renderPostgresUnit = (spec: PostgresSpec): string => {
  validateSpec(spec);
  return [
    "[Unit]",
    `Description=Scalia managed database ${spec.name}`,
    "",
    "[Container]",
    `Image=${spec.image}`,
    `ContainerName=${spec.name}`,
    `Network=${spec.network}`,
    `IP=${spec.ip}`,
    "UserNS=auto",
    "PodmanArgs=--runtime=runc",
    "Privileged=false",
    "DropCapability=ALL",
    ...POSTGRES_CAPABILITIES.map((cap) => `AddCapability=${cap}`),
    "NoNewPrivileges=true",
    `PidsLimit=${spec.pidsLimit}`,
    `Volume=${spec.dataVolume}:/var/lib/postgresql/data`,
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
