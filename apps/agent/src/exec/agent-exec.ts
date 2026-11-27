// Agent executor (T027, ADR-007, RNF-02, RNF-05). The root side of the agent takes one typed operation
// per socket line and runs it. The operation list is closed: a name outside it is refused before any
// field is read, and no operation carries a free-form command. Each operation becomes an argv array;
// no shell string is ever built, and every name or path is validated before it reaches an argv.

import { Schema } from "effect";
import type { Refusal, Result } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type ExecRefusal = Refusal<
  "malformed-request" | "line-too-long" | "unknown-operation" | "invalid-operation" | "executor"
>;

// Runs one argv. The real implementation is createSystemExecutor; tests inject a fake so no command runs.
export type CommandResult = { readonly exitCode: number; readonly output: string };

export type AgentExecutor = {
  readonly run: (args: string[]) => Promise<CommandResult>;
  readonly writeFile: (path: string, contents: string) => Promise<void>;
};

// Socket framing: one JSON request per line, at most 64 KiB per line (bytes, newline excluded).
export const MAX_LINE_BYTES = 64 * 1024;
const MAX_OUTPUT_CHARS = 1000;
const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).byteLength;

const NUL = String.fromCharCode(0);
const noNul = Schema.makeFilter<string>((text) => !text.includes(NUL));

// Unit names are the quadlet unit names: lowercase letters, digits and dashes. No shell metacharacter,
// space, slash or line break can match, so a name cannot change the argv it is placed in.
const UnitName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/));
// A quadlet unit as exec/quadlet.ts renders it: a [Unit] section followed by a [Container] section.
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
// A WireGuard config as the API renderer writes it. wg syncconf rejects Address and MTU, so the
// planner strips them from the file and applies them with ip; the schema requires both to be present.
const WgAddress = /^Address = ([0-9a-fA-F.:/]+)$/m;
const WgMtu = /^MTU = (\d{3,5})$/m;
const WgConfig = Schema.String.check(
  Schema.isPattern(/^\[Interface\]\n/),
  noNul,
  Schema.makeFilter((text: string) => WgAddress.test(text) && WgMtu.test(text)),
);
const WireguardApply = Schema.Struct({ op: Schema.Literal("wireguard.apply"), config: WgConfig });
const CaddyReload = Schema.Struct({
  op: Schema.Literal("caddy.reload"),
  config: Schema.Record(Schema.String, Schema.Unknown),
});
const ServiceStart = Schema.Struct({ op: Schema.Literal("service.start"), unit: UnitName });
const ServiceStop = Schema.Struct({ op: Schema.Literal("service.stop"), unit: UnitName });

// Point-in-time restore (T068, T071): a restored instance is a data directory under PITR_ROOT, run as the postgres user.
// Every field that reaches a path or an argv is pinned by pattern: an instance is a UUID, a stanza is a pgBackRest name,
// and the point in time is an ISO 8601 instant in UTC (pgBackRest reads a target without a zone as local time).
const InstanceId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
);
const StanzaName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/));
const PointInTime = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/));
const InstancePort = Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 }));
const PitrRestore = Schema.Struct({
  op: Schema.Literal("pitr.restore"),
  instance: InstanceId,
  stanza: StanzaName,
  pointInTime: PointInTime,
});
const PitrStart = Schema.Struct({
  op: Schema.Literal("pitr.start"),
  instance: InstanceId,
  port: InstancePort,
});
const PitrCheck = Schema.Struct({
  op: Schema.Literal("pitr.check"),
  instance: InstanceId,
  port: InstancePort,
});
const PitrStop = Schema.Struct({ op: Schema.Literal("pitr.stop"), instance: InstanceId });
const PitrDiscard = Schema.Struct({ op: Schema.Literal("pitr.discard"), instance: InstanceId });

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
  BridgeApply,
]);
export type AgentOperation = typeof AgentOperation.Type;

// The closed list, in the order the union declares it. Kept beside the union so a new member is added in one place.
export const OPERATION_NAMES: ReadonlyArray<string> = [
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
  "bridge.apply",
];

const QUADLET_DIR = "/etc/containers/systemd";
const RUN_DIR = "/run/scalia";
// ponytail: fixed interface name; a second WireGuard interface needs the name in the operation.
const WG_INTERFACE = "wg0";

// What one operation does on the host: files to write first, then argv arrays to run in order.
type Plan = {
  readonly files: ReadonlyArray<{ readonly path: string; readonly contents: string }>;
  readonly commands: ReadonlyArray<ReadonlyArray<string>>;
  // Commands whose failure is the desired state when their output says so: an object already in place (bridge.apply) or
  // already gone (pitr.discard). Any other failure still stops the operation.
  readonly tolerated?: ReadonlyArray<{
    readonly index: number;
    readonly outputs: ReadonlyArray<string>;
  }>;
};

const PG_BIN = "/usr/lib/postgresql/18/bin";
// ponytail: PostgreSQL 18 paths are fixed; a second major version needs the version in the operation.
const AS_POSTGRES = ["runuser", "-u", "postgres", "--"];
const PITR_ROOT = "/var/lib/scalia/restores";
const instanceDir = (instance: string): string => `${PITR_ROOT}/${instance}`;
const socketDir = (instance: string): string => `/run/scalia/pg-${instance}`;
// The restored server listens only on its unix socket and on the given port (no TCP listener), so a restored copy
// never answers the network. Local access is by the postgres OS user (peer), which the planner's hba file allows.
const instanceConf = (instance: string, port: number): string =>
  `port = ${port}\nlisten_addresses = ''\nunix_socket_directories = '${socketDir(instance)}'\narchive_mode = off\nhot_standby = off\n`;

// Pure: maps a validated operation to its plan. Only validated fields reach an argv.
export const planOperation = (op: AgentOperation): Plan => {
  switch (op.op) {
    case "quadlet.apply":
      return {
        files: [{ path: `${QUADLET_DIR}/${op.unit}.container`, contents: op.contents }],
        commands: [["systemctl", "daemon-reload"]],
      };
    case "nftables.apply":
      return {
        files: [{ path: `${RUN_DIR}/nftables.nft`, contents: op.ruleset }],
        commands: [["nft", "-f", `${RUN_DIR}/nftables.nft`]],
      };
    case "wireguard.apply": {
      const address = op.config.match(WgAddress)?.[1] ?? "";
      const mtu = op.config.match(WgMtu)?.[1] ?? "";
      const stripped = op.config
        .split("\n")
        .filter((line) => !/^(Address|MTU|DNS|SaveConfig)\s*=/.test(line))
        .join("\n");
      return {
        files: [{ path: `${RUN_DIR}/wg.conf`, contents: stripped }],
        commands: [
          ["wg", "syncconf", WG_INTERFACE, `${RUN_DIR}/wg.conf`],
          ["ip", "address", "replace", address, "dev", WG_INTERFACE],
          ["ip", "link", "set", "dev", WG_INTERFACE, "mtu", mtu],
        ],
      };
    }
    case "caddy.reload":
      return {
        files: [{ path: `${RUN_DIR}/caddy.json`, contents: JSON.stringify(op.config) }],
        commands: [["caddy", "reload", "--config", `${RUN_DIR}/caddy.json`, "--adapter", "json"]],
      };
    case "service.start":
      return { files: [], commands: [["systemctl", "start", `${op.unit}.service`]] };
    case "service.stop":
      return { files: [], commands: [["systemctl", "stop", `${op.unit}.service`]] };
    case "pitr.restore": {
      // pgBackRest wants an empty data directory, so the directory is created here and filled by the restore alone.
      const target = op.pointInTime.replace("T", " ").replace("Z", "+00");
      return {
        files: [],
        commands: [
          ["install", "-d", "-o", "postgres", "-g", "postgres", "-m", "700", PITR_ROOT],
          [
            "install",
            "-d",
            "-o",
            "postgres",
            "-g",
            "postgres",
            "-m",
            "700",
            instanceDir(op.instance),
          ],
          [
            ...AS_POSTGRES,
            "pgbackrest",
            `--stanza=${op.stanza}`,
            `--pg1-path=${instanceDir(op.instance)}`,
            "--type=time",
            `--target=${target}`,
            "--target-action=promote",
            "restore",
          ],
        ],
      };
    }
    case "pitr.start": {
      const dir = instanceDir(op.instance);
      return {
        files: [
          { path: `${dir}/postgresql.conf`, contents: instanceConf(op.instance, op.port) },
          {
            path: `${dir}/pg_hba.conf`,
            contents: "local all postgres peer\nlocal all all reject\n",
          },
          { path: `${dir}/pg_ident.conf`, contents: "# no user maps\n" },
        ],
        commands: [
          [
            "install",
            "-d",
            "-o",
            "postgres",
            "-g",
            "postgres",
            "-m",
            "755",
            socketDir(op.instance),
          ],
          [
            ...AS_POSTGRES,
            `${PG_BIN}/pg_ctl`,
            "-D",
            dir,
            "-l",
            `${dir}/server.log`,
            "-w",
            "-t",
            "60",
            "start",
          ],
        ],
      };
    }
    case "pitr.check":
      // Passes only when the server answers on its socket and is out of recovery: a promoted instance.
      return {
        files: [],
        commands: [
          [
            ...AS_POSTGRES,
            `${PG_BIN}/psql`,
            "-h",
            socketDir(op.instance),
            "-p",
            String(op.port),
            "-U",
            "postgres",
            "-d",
            "postgres",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-Atc",
            "select 1/(1 - pg_is_in_recovery()::int)",
          ],
        ],
      };
    case "pitr.stop":
      return {
        files: [],
        commands: [
          [
            ...AS_POSTGRES,
            `${PG_BIN}/pg_ctl`,
            "-D",
            instanceDir(op.instance),
            "-m",
            "fast",
            "-w",
            "-t",
            "60",
            "stop",
          ],
        ],
      };
    case "pitr.discard":
      // Removes only the directories of this instance. The driver stops the server before it discards.
      return {
        files: [],
        commands: [
          ["rm", "-rf", instanceDir(op.instance)],
          ["rm", "-rf", socketDir(op.instance)],
        ],
      };
    case "bridge.apply":
      return {
        files: [],
        commands: [
          ["ip", "link", "add", op.name, "type", "bridge"],
          ["ip", "address", "replace", op.address, "dev", op.name],
          ["ip", "link", "set", "dev", op.name, "mtu", String(op.mtu), "up"],
        ],
        tolerated: [{ index: 0, outputs: ["File exists"] }],
      };
  }
};

const refuseLong = (): ExecRefusal =>
  fail(
    "line-too-long",
    `request line is longer than ${MAX_LINE_BYTES} bytes`,
    "send one request per line, and split large content before sending it",
  ).error;

// Splits a socket buffer into complete lines. The unfinished tail stays in `rest` until its newline arrives.
export const splitFrames = (
  buffer: string,
): Result<{ readonly lines: ReadonlyArray<string>; readonly rest: string }, ExecRefusal> => {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  if (byteLength(rest) > MAX_LINE_BYTES) return { ok: false, error: refuseLong() };
  const lines = parts.map((line) => line.replace(/\r$/, ""));
  if (lines.some((line) => byteLength(line) > MAX_LINE_BYTES))
    return { ok: false, error: refuseLong() };
  return { ok: true, value: { lines, rest } };
};

// Decodes one request line into a typed operation. Every failure is a typed refusal with cause and fix.
export const decodeRequest = (line: string): Result<AgentOperation, ExecRefusal> => {
  if (byteLength(line) > MAX_LINE_BYTES) return { ok: false, error: refuseLong() };
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (error) {
    return fail(
      "malformed-request",
      `request is not valid JSON: ${message(error)}`,
      "send one JSON object per line with an op field",
    );
  }
  const op =
    typeof raw === "object" && raw !== null && "op" in raw && typeof raw.op === "string"
      ? raw.op
      : undefined;
  if (op === undefined)
    return fail(
      "malformed-request",
      "request is not a JSON object with a string op field",
      "send one JSON object per line with an op field",
    );
  if (!OPERATION_NAMES.includes(op))
    return fail(
      "unknown-operation",
      `operation "${op}" is not in the closed list`,
      `use one of: ${OPERATION_NAMES.join(", ")}`,
    );
  try {
    return { ok: true, value: Schema.decodeUnknownSync(AgentOperation)(raw) };
  } catch (error) {
    return fail(
      "invalid-operation",
      `${op} has an invalid field: ${message(error)}`,
      "names allow lowercase letters, digits and dashes; paths allow letters, digits, dots, dashes and slashes",
    );
  }
};

// Runs a validated operation: writes its files, then runs its argv arrays in order. Stops at the first
// non-zero exit, so a later command never runs on top of a failed earlier one.
export const runOperation = async (
  op: AgentOperation,
  executor: AgentExecutor,
): Promise<Result<AgentOperation["op"], ExecRefusal>> => {
  const plan = planOperation(op);
  try {
    for (const file of plan.files) await executor.writeFile(file.path, file.contents);
  } catch (error) {
    return fail(
      "executor",
      `${op.op} could not write its file: ${message(error)}`,
      "check that the agent user can write the target directory",
    );
  }
  for (const [index, args] of plan.commands.entries()) {
    const result = await executor.run([...args]).catch((error: unknown) => ({
      exitCode: -1,
      output: message(error),
    }));
    // A tolerated failure is the desired state: the object is already in place, or already gone.
    const alreadyThere = (plan.tolerated ?? []).some(
      (rule) => rule.index === index && rule.outputs.some((text) => result.output.includes(text)),
    );
    if (result.exitCode !== 0 && !alreadyThere)
      return fail(
        "executor",
        `${args[0]} exited ${result.exitCode}: ${result.output.slice(0, MAX_OUTPUT_CHARS)}`,
        "read the output above; the operation is refused and nothing after it ran",
      );
  }
  return { ok: true, value: op.op };
};

// One socket line in, one JSON response line out. The caller owns the listener and feeds it lines.
export const handleLine = async (line: string, executor: AgentExecutor): Promise<string> => {
  const decoded = decodeRequest(line);
  const result = decoded.ok ? await runOperation(decoded.value, executor) : decoded;
  return JSON.stringify(
    result.ok ? { ok: true, op: result.value } : { ok: false, ...result.error },
  );
};

// The real executor. Arguments go to Bun.spawn as an array, never as a shell string.
export const createSystemExecutor = (): AgentExecutor => ({
  run: async (args) => {
    const proc = Bun.spawn([...args], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, output: `${stdout}${stderr}`.trim() };
  },
  writeFile: async (path, contents) => {
    await Bun.write(path, contents);
  },
});
