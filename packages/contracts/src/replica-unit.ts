// Quadlet unit for one replica (ADR-004, ADR-020). The one renderer and the one rule set: the panel renders the unit it sends
// (apps/api deploy/replica-start.ts), and the agent checks every unit it receives with the same rules (apps/agent exec/quadlet.ts).
// Values are validated, never shell-escaped: a value that could break out of its line is refused instead. Pure: no I/O.

// The secrets root: a replica's secret files live in <SECRETS_ROOT>/<unit>, a tmpfs directory the agent refills.
// ponytail: one tmpfs directory per unit, all under this root; a unit named elsewhere needs the root in the operation.
export const SECRETS_ROOT = "/run/scalia/secrets";
// The description renderReplicaUnit writes into every replica unit: how a loaded replica is told from another service.
export const REPLICA_DESCRIPTION = "Scalia replica ";
// The user namespace of a replica (and of a managed database): auto, with the size named. Podman 4.9 sizes a bare auto itself
// under systemd and refuses the start (bug podman4-userns-systemd); 65536 is the size Podman 5 picks.
export const CONTAINER_USERNS = "auto:size=65536";

export type ReplicaSpec = {
  readonly name: string;
  readonly image: string;
  readonly ip: string;
  readonly network: string;
  readonly memoryMb: number;
  readonly pidsLimit: number;
  readonly env: Readonly<Record<string, string>>;
  // Non-root UID inside the container. Under gVisor UserNS=auto is not applied (spike.md),
  // so root in the container would be root on the host.
  readonly uid: number;
  // Process the container runs. Without it the image default runs, and a one-shot default exits 0
  // and restart-loops (spike, specs/001-foundation-mvp/spike.md).
  readonly command: readonly string[];
  // Host directory of the unit's secret files (agent exec/secrets.ts), mounted read-only at /run/secrets. Optional: a replica
  // with no secrets mounts nothing.
  readonly secretsDir?: string;
  // The pair gateway, where the agent answers internal names and forwards the others (T051). Optional: without it the
  // container keeps the network's default resolver.
  readonly dns?: string;
};

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NO_LINE_BREAKS = /[\r\n\0]/;
// An environment name is a SecretName (packages/domain/src/schemas.ts). This package does not depend on @scalia/domain, so the
// pattern is written here, as panel.ts does for its own mirrors.
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
// Full reference pinned by digest: repository@sha256:<64 hex>. Tags are refused.
const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;
// A replica's secrets directory is <SECRETS_ROOT>/<unit>: one level under the root, so no dot segment can match, and no space
// or line break either. It goes into a Volume= line.
const SECRET_UNIT = /^[a-z0-9-]+$/;
const isSecretsDir = (path: string): boolean =>
  path.startsWith(`${SECRETS_ROOT}/`) && SECRET_UNIT.test(path.slice(SECRETS_ROOT.length + 1));
// A network is a name: host, container:<id> and ns:<path> are not, and neither is any other mode with a colon.
const IPV4_ADDRESS = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const NETWORK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const isNetworkName = (value: string): boolean => NETWORK_NAME.test(value) && value !== "host";

export const renderReplicaUnit = (spec: ReplicaSpec): string => {
  if (!NAME.test(spec.name)) throw new Error(`invalid replica name "${spec.name}"`);
  if (!PINNED_IMAGE.test(spec.image))
    throw new Error("image must be pinned by digest (sha256:...), tags are refused");
  for (const [key, value] of Object.entries(spec.env)) {
    if (!ENV_NAME.test(key)) throw new Error(`invalid env name "${key}"`);
    if (NO_LINE_BREAKS.test(value)) throw new Error(`env value for ${key} contains a line break`);
  }
  if (spec.command.length === 0) throw new Error("command must have at least one argument");
  for (const arg of spec.command)
    if (NO_LINE_BREAKS.test(arg)) throw new Error("command argument contains a line break");
  if (!Number.isSafeInteger(spec.uid) || spec.uid < 1)
    throw new Error("uid must be a non-root integer (1 or more)");
  if (spec.secretsDir !== undefined && !isSecretsDir(spec.secretsDir))
    throw new Error(`secrets directory must be ${SECRETS_ROOT}/<unit>`);
  if (!isNetworkName(spec.network))
    throw new Error(
      `network "${spec.network}" is not a network name (host, container:... and ns:... are refused)`,
    );
  if (spec.dns !== undefined && !IPV4_ADDRESS.test(spec.dns))
    throw new Error(`DNS server "${spec.dns}" is not an IPv4 address`);
  if (spec.memoryMb < 16) throw new Error("memory limit is too small to run anything");
  // Measured: the gVisor sentry does not start with fewer than 256 tasks in its cgroup (32 and 64 failed).
  if (spec.pidsLimit < 256)
    throw new Error("the task limit must be at least 256: the gVisor sentry needs that many tasks");
  const env = Object.entries(spec.env).map(([key, value]) => `Environment=${key}=${value}`);
  return [
    "[Unit]",
    `Description=${REPLICA_DESCRIPTION}${spec.name}`,
    "",
    "[Container]",
    `Image=${spec.image}`,
    `ContainerName=${spec.name}`,
    `Exec=${spec.command.map((arg) => JSON.stringify(arg)).join(" ")}`,
    `Network=${spec.network}`,
    `IP=${spec.ip}`,
    `UserNS=${CONTAINER_USERNS}`,
    `User=${spec.uid}`,
    "PodmanArgs=--runtime=runsc",
    "DropCapability=ALL",
    "NoNewPrivileges=true",
    "ReadOnly=true",
    "Tmpfs=/tmp",
    ...env,
    ...(spec.secretsDir === undefined ? [] : [`Volume=${spec.secretsDir}:/run/secrets:ro,Z,idmap`]),
    ...(spec.dns === undefined ? [] : [`DNS=${spec.dns}`]),
    "",
    "[Service]",
    "Restart=always",
    // The task limit is set on the unit's cgroup, not by podman: with runsc, podman --pids-limit failed to start
    // the sandbox intermittently, while the cgroup limit holds. gVisor needs more than 32 tasks for its own sentry.
    `TasksMax=${spec.pidsLimit}`,
    // The memory limit is set on the unit's cgroup too, for the same reason: Quadlet's Memory key is refused by podman 4.9.3.
    `MemoryMax=${spec.memoryMb}M`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
};

// The keys a replica unit file may carry, by section. Each one is written by renderReplicaUnit or needed by the platform.
// A key outside this list is refused, because Quadlet and systemd would act on it: Mount= runs an image that replica.start
// never verified, Rootfs= runs a directory, AddDevice= hands the container a host device, and a Quadlet key that adds an
// Exec line could run any command. replica.start checks the same list on the installed file and on the loaded unit.
export const UNIT_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  // The name systemctl shows for the unit.
  Unit: ["Description"],
  Container: [
    // The one reference the unit runs, pinned by digest: imageOfUnit reads it and replica.start verifies it.
    "Image",
    // The container's name, and the command it runs (the argv, JSON-quoted by renderReplicaUnit).
    "ContainerName",
    "Exec",
    // The network the replica joins and its address on that network.
    "Network",
    "IP",
    // User namespace mode (auto), and the non-root UID the process runs as inside the container.
    "UserNS",
    "User",
    // Extra podman arguments: only PODMAN_RUNTIME is allowed, and its value is checked.
    "PodmanArgs",
    // Capabilities dropped (all of them), no privilege gain, a read-only root filesystem, a tmpfs for /tmp.
    "DropCapability",
    "NoNewPrivileges",
    "ReadOnly",
    "Tmpfs",
    // One per environment value of the replica (names and values are checked by renderReplicaUnit).
    "Environment",
    // The secrets directory, mounted read-only: its source must be the unit's directory under SECRETS_ROOT (SECRETS_MOUNT).
    "Volume",
    // The resolver the container uses: the pair gateway, where the agent's DNS listens (T051).
    "DNS",
  ],
  // The restart policy, and the task and memory limits set on the unit's cgroup (the gVisor sentry needs the task limit).
  Service: ["Restart", "TasksMax", "MemoryMax"],
  // Whether systemd starts the unit at boot.
  Install: ["WantedBy"],
};

// The one runtime a replica unit may name in PodmanArgs: gVisor (runsc), the sandbox of every replica.
const PODMAN_RUNTIME = "--runtime=runsc";
// A Volume line is the secrets mount and nothing else: <SECRETS_ROOT>/<unit> mounted read-only at /run/secrets, optionally with
// ,Z and ,idmap. idmap lets the replica's non-root UID under UserNS=auto read the files the agent gave that UID on the host
// (bug secrets-unreadable-userns). Any other source (an image, a home directory, the state directory, a host path outside
// SECRETS_ROOT) is refused. The root holds no regex metacharacter, so it is spliced into the pattern as it is.
const SECRETS_MOUNT = new RegExp(`^${SECRETS_ROOT}/[a-z0-9-]+:/run/secrets:ro(,Z)?(,idmap)?$`);
const SECTION_LINE = /^\s*\[([A-Za-z]+)\]\s*$/;
const KEY_LINE = /^\s*([A-Za-z]+)\s*=(.*)$/;

// The rule each key's value must satisfy, and what the rule wants in words for the refusal. A value outside its rule is a
// problem, named by the key and the value.
type ValueRule = { readonly accepts: (value: string) => boolean; readonly wants: string };
const RULES = {
  // A non-zero UID: root in the container would be root on the host under gVisor.
  User: { accepts: (value) => /^[1-9]\d*$/.test(value), wants: "a non-zero UID" },
  // Only auto: a host user namespace puts the container's root on the host's uid 0.
  // Plain auto stays accepted: a unit installed before the size was named is still the replica's own.
  UserNS: {
    accepts: (value) => value === CONTAINER_USERNS || value === "auto",
    wants: `UserNS=${CONTAINER_USERNS}`,
  },
  // A named network: host joins the host's network, container:<id> and ns:<path> join another namespace.
  Network: { accepts: isNetworkName, wants: "a network name (not host, container:... or ns:...)" },
  // The runtime is gVisor and nothing else (PodmanArgs is the only way to pass a podman argument).
  PodmanArgs: { accepts: (value) => value === PODMAN_RUNTIME, wants: PODMAN_RUNTIME },
  // A read-only root filesystem and no privilege gain are the hardening of every replica.
  ReadOnly: { accepts: (value) => value === "true", wants: "true" },
  NoNewPrivileges: { accepts: (value) => value === "true", wants: "true" },
  // The secrets mount, read-only, from the unit's own directory under SECRETS_ROOT.
  Volume: {
    accepts: (value) => SECRETS_MOUNT.test(value),
    wants: `${SECRETS_ROOT}/<unit>:/run/secrets:ro, optionally ,Z and ,idmap`,
  },
  // The description the replica is named by (the prefix renderReplicaUnit writes): replicas.ts counts a loaded unit by its
  // fragment, not by this text, so the description is only checked here to keep every replica unit recognisable.
  Description: {
    accepts: (value) => value.startsWith(REPLICA_DESCRIPTION),
    wants: `a description that starts with "${REPLICA_DESCRIPTION}"`,
  },
  // All capabilities dropped: the container holds none, whatever the image's defaults grant.
  DropCapability: { accepts: (value) => value === "ALL", wants: "ALL" },
} satisfies Readonly<Record<string, ValueRule>>;
// The same rules, indexed by key name: a key the rules do not name has no entry.
const VALUE_RULES: Readonly<Record<string, ValueRule | undefined>> = RULES;

// The keys every replica carries with an accepted value, by section: the description that names the replica, and the
// [Container] keys the renderer writes. The renderer writes all of them; a unit without one would run with the image's
// defaults (a root user, the host network, every capability), so the unit is refused without it.
const REQUIRED_KEYS: ReadonlyArray<{ readonly section: string; readonly name: string }> = [
  { section: "Unit", name: "Description" },
  { section: "Container", name: "User" },
  { section: "Container", name: "UserNS" },
  { section: "Container", name: "Network" },
  { section: "Container", name: "PodmanArgs" },
  { section: "Container", name: "ReadOnly" },
  { section: "Container", name: "NoNewPrivileges" },
  { section: "Container", name: "DropCapability" },
];

// The problems of a unit file against UNIT_KEYS and VALUE_RULES: each key or section outside the list, each value outside
// its rule, each required key missing, and more than one Volume. Empty when the file is allowed. Every line that looks like a
// key is checked, even when it is a continuation of a value, so a key cannot hide in one: at worst a value that systemd reads
// as text is refused.
export const unitKeyProblems = (text: string): ReadonlyArray<string> => {
  const problems: string[] = [];
  // The "section.key" pairs that appear with an accepted value.
  const accepted = new Set<string>();
  let volumes = 0;
  let section: string | undefined;
  for (const line of text.split("\n")) {
    const header = SECTION_LINE.exec(line);
    if (header !== null) {
      section = header[1];
      if (section === undefined || !Object.hasOwn(UNIT_KEYS, section))
        problems.push(`section [${section ?? ""}]`);
      continue;
    }
    const key = KEY_LINE.exec(line);
    if (key === null) continue;
    const name = key[1] ?? "";
    const value = (key[2] ?? "").trim();
    const allowed = section !== undefined && (UNIT_KEYS[section]?.includes(name) ?? false);
    if (!allowed) {
      problems.push(`${name} in [${section ?? "no section"}]`);
      continue;
    }
    if (section === "Container" && name === "Volume") volumes += 1;
    const rule = Object.hasOwn(VALUE_RULES, name) ? VALUE_RULES[name] : undefined;
    if (rule === undefined) continue;
    if (!rule.accepts(value)) problems.push(`${name}=${value} (needs ${rule.wants})`);
    else accepted.add(`${section}.${name}`);
  }
  for (const { section: required, name } of REQUIRED_KEYS)
    if (!accepted.has(`${required}.${name}`)) problems.push(`${name} missing from [${required}]`);
  if (volumes > 1)
    problems.push(`${volumes} Volume lines (a replica has at most the secrets mount)`);
  return problems;
};

// The podman flags that the keys of a replica unit generate. Quadlet writes Network= as --network, User= as --user, UserNS= as
// --userns, Volume= as --volume, PodmanArgs= as given and NoNewPrivileges= as --security-opt, so each flag is checked by the rule
// of the key it comes from. A flag that no allowed key writes is refused by name (REFUSED_FLAGS).
const GENERATED_FLAGS: Readonly<Record<string, (value: string) => boolean>> = {
  network: RULES.Network.accepts,
  net: RULES.Network.accepts,
  user: RULES.User.accepts,
  u: RULES.User.accepts,
  userns: RULES.UserNS.accepts,
  volume: RULES.Volume.accepts,
  v: RULES.Volume.accepts,
  runtime: (value) => `--runtime=${value}` === PODMAN_RUNTIME,
  "security-opt": (value) => value === "no-new-privileges",
};
// Flags that would widen what a container may reach (privileges, namespaces shared with the host, devices, mounts of images
// or directories). No allowed key writes them, so one in a loaded command is refused.
const REFUSED_FLAGS: ReadonlySet<string> = new Set([
  "privileged",
  "cap-add",
  "mount",
  "rootfs",
  "device",
  "pid",
  "ipc",
  "uts",
  "cgroupns",
  "pod",
  "volumes-from",
  "group-add",
  "sysctl",
  "env-host",
  "systemd",
]);

// The problems of the podman flags in the tokens of one ExecStart (the command the loaded unit runs, before its image and after
// it alike: podman takes a flag wherever it is). A flag of GENERATED_FLAGS is checked by its rule, and its value is the next token
// when it is not written with =. A short flag cluster that carries v or u is refused, since its value cannot be read reliably.
// Empty when the flags are the replica's own.
export const execFlagProblems = (tokens: ReadonlyArray<string>): ReadonlyArray<string> => {
  const problems: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    let name: string;
    let value: string | undefined;
    let shown: string;
    if (token.startsWith("--")) {
      const equals = token.indexOf("=");
      name = equals === -1 ? token.slice(2) : token.slice(2, equals);
      // A flag with a value may take it as the next token (--network host): that token is its value.
      if (equals === -1 && Object.hasOwn(GENERATED_FLAGS, name)) {
        value = tokens[index + 1];
        index += 1;
      } else value = equals === -1 ? undefined : token.slice(equals + 1);
      shown = `--${name}`;
    } else if (token === "-v" || token === "-u") {
      name = token.slice(1);
      value = tokens[index + 1];
      index += 1;
      shown = `-${name}`;
    } else if (token.startsWith("-") && /[vu]/.test(token)) {
      problems.push(`${token} (a short flag that carries a volume or a user)`);
      continue;
    } else continue;
    if (REFUSED_FLAGS.has(name)) {
      problems.push(shown);
      continue;
    }
    const rule = Object.hasOwn(GENERATED_FLAGS, name) ? GENERATED_FLAGS[name] : undefined;
    if (rule === undefined) continue;
    if (value === undefined || !rule(value))
      problems.push(`${shown}${shown.startsWith("--") ? "=" : " "}${value ?? ""}`);
  }
  return problems;
};
