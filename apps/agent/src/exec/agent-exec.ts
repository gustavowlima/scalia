// Agent executor (T027, ADR-007, RNF-02, RNF-05). The root side of the agent takes one typed operation
// per socket line and runs it. The operation list is closed: a name outside it is refused before any
// field is read, and no operation carries a free-form command. Each operation becomes an argv array;
// no shell string is ever built, and every name or path is validated before it reaches an argv.

import { BunHttpClient, BunServices } from "@effect/platform-bun";
import type { AgentOperation, ExecQuery, ExecRequest, WireguardOperation } from "@scalia/contracts";
import {
  AgentOperation as AgentOperationSchema,
  EXEC_REQUEST_NAMES,
  ExecQuery as ExecQuerySchema,
  QUERY_NAMES,
} from "@scalia/contracts";
import { Effect, FileSystem, Layer, ManagedRuntime, Option, type Path, Schema } from "effect";
import { applyCaddyConfig, type CaddyRefusal } from "@/exec/caddy";
import { installCertificate } from "@/exec/certificate-install";
import { type CommandResult, CommandRunner } from "@/exec/command";
import { createDatabase, deleteDatabase } from "@/exec/database";
import { isRestoreOperation, runRestoreOperation } from "@/exec/database-restore";
import { ExecLock } from "@/exec/exec-lock";
import { provisionVault } from "@/exec/luks";
import { planBridge, planNftables } from "@/exec/nftables";
import type { Plan } from "@/exec/plan";
import { pgbackrestIn } from "@/exec/postgres";
import { applyUnit } from "@/exec/quadlet";
import { runQuery } from "@/exec/queries";
import { Redactor } from "@/exec/redact";
import { checkReplicaStop, startReplica } from "@/exec/replica-ops";
import { QUADLET_DIR } from "@/exec/replicas";
import { SealVault } from "@/exec/seal";
import { deliverForOperation } from "@/exec/secrets-deliver";
import { SecretsRestored } from "@/exec/secrets-restored";
import { wipeState } from "@/exec/state-disk";
import { WG_CONFIG_NAME, wireguardPlan } from "@/exec/wireguard";
import type { Refusal, Result } from "@/reconcile/types";
import { asResult, fail, message } from "@/reconcile/types";

export { type CommandResult, CommandRunner } from "@/exec/command";
export { asResult, QUADLET_DIR };

export type ExecRefusal = Refusal<
  "malformed-request" | "line-too-long" | "unknown-operation" | "invalid-operation" | "executor"
>;

// Everything an operation may need from the host. Tests provide fakes for each; the live host provides the real ones.
export type HostServices =
  | CommandRunner
  | FileSystem.FileSystem
  | Path.Path
  | SealVault
  | Redactor
  | ExecLock
  | SecretsRestored;

// The live host: real processes, real files and the sealed vault, through the Bun platform layer. The exec lock and the
// secrets-restored flag are built here once, so every request of the process takes the same lock and sees the same flag.
const Runtime = Layer.mergeAll(BunServices.layer, Redactor.layer);
const Runner = CommandRunner.layer.pipe(Layer.provide(Runtime));
const Vault = SealVault.layer.pipe(Layer.provide(Layer.mergeAll(Runner, Runtime)));
export const AgentHostLayer: Layer.Layer<HostServices> = Layer.mergeAll(
  Runtime,
  Runner,
  Vault,
  ExecLock.layer,
  SecretsRestored.layer,
);

// One runtime for the whole process. Its Redactor is the one every value is remembered in, so a secret learned at boot
// (onHost) is hidden from the logs that the main loop writes later. Building a fresh host per call would lose it.
export const hostRuntime = ManagedRuntime.make(Layer.mergeAll(AgentHostLayer, BunHttpClient.layer));

// Runs an effect on this host and gives its value as a Promise. The Promise is the boundary for the VM tests and for
// the reconcile loop, which the rest of the codebase awaits; the program itself is Effect.
export const onHost = <A, E>(program: Effect.Effect<A, E, HostServices>): Promise<A> =>
  hostRuntime.runPromise(program);

// Runs one raw command through the runner the operations use. Tests and tooling run it with onHost.
export const runCommand = (
  args: ReadonlyArray<string>,
): Effect.Effect<CommandResult, never, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    return yield* runner.run(args);
  });

// Socket framing: one JSON request per line, at most 64 KiB per line (bytes, newline excluded).
export const MAX_LINE_BYTES = 64 * 1024;
const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).byteLength;

// caddy.reload is not a plan: it goes through applyCaddyConfig (runOperation), which keeps the previous file on refusal.
export type CaddyReloadOperation = Extract<AgentOperation, { readonly op: "caddy.reload" }>;
// The operations that run their own steps, not a plan: caddy.reload (applyCaddyConfig keeps the previous file on refusal),
// quadlet.apply (applyUnit restores the previous unit on a failed reload), replica.start (startReplica checks, reloads,
// and checks the loaded unit before it starts), disk.wipe (wipeState) and vault.provision: their ordering is explicit in
// their own modules. vault.provision runs its own steps too (provisionVault in luks.ts writes the vault record once, and refuses a second one).
// certificate.install opens, checks and writes its files, then reloads Caddy (certificate-install.ts restores the previous pair on refusal).
type OwnSteps = Extract<
  AgentOperation,
  {
    readonly op:
      | "caddy.reload"
      | "quadlet.apply"
      | "replica.start"
      | "disk.wipe"
      | "vault.provision"
      | "certificate.install"
      | "secrets.deliver"
      | "db.create"
      | "db.delete"
      | "pitr.restore"
      | "pitr.start"
      | "pitr.check"
      | "pitr.stop"
      | "pitr.discard"
      | "pitr.switch";
  }
>;
type ReplicaStop = Extract<AgentOperation, { readonly op: "replica.stop" }>;

// Pure: maps a validated operation to its plan. Only validated fields reach an argv. WireGuard is planned by
// wireguardPlan, because its plan needs the sealed key.

export const planOperation = (
  op: Exclude<AgentOperation, WireguardOperation | OwnSteps | ReplicaStop>,
): Plan => {
  switch (op.op) {
    case "nftables.apply":
      return planNftables(op.ruleset);
    case "service.start":
      return { files: [], commands: [["systemctl", "start", `${op.unit}.service`]] };
    case "service.stop":
      return { files: [], commands: [["systemctl", "stop", `${op.unit}.service`]] };
    case "bridge.apply":
      return planBridge(op);
    case "image.pull":
      return { files: [], commands: [["podman", "pull", op.reference]] };
    case "db.backupCheck":
      // The repo answers with the instance's credential, and a WAL segment reaches it now.
      return { files: [], commands: [pgbackrestIn(op.instance, ["check"])] };
    case "replica.health":
      // Exit 0 when the path answers with a success status; curl's own output names the refusal otherwise.
      return {
        files: [],
        commands: [
          [
            "curl",
            "-fsS",
            "--max-time",
            "5",
            "-o",
            "/dev/null",
            `http://${op.address}:${op.port}${op.path}`,
          ],
        ],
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

// Decodes one request line into a typed request. Every failure is a typed refusal with cause and fix. A name is first
// checked against the closed lists, so the schema for the matching list decodes it.
export const decodeRequest = (line: string): Result<ExecRequest, ExecRefusal> => {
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
  if (!EXEC_REQUEST_NAMES.includes(op))
    return fail(
      "unknown-operation",
      `operation "${op}" is not in the closed list`,
      `use one of: ${EXEC_REQUEST_NAMES.join(", ")}`,
    );
  try {
    const value: ExecRequest = (QUERY_NAMES as ReadonlyArray<string>).includes(op)
      ? Schema.decodeUnknownSync(ExecQuerySchema)(raw)
      : Schema.decodeUnknownSync(AgentOperationSchema)(raw);
    return { ok: true, value };
  } catch (error) {
    return fail(
      "invalid-operation",
      `${op} has an invalid field: ${message(error)}`,
      op === "disk.wipe"
        ? 'send exactly {"op":"disk.wipe","confirm":"erase-state-disk"}; the wipe has no other field'
        : "names allow lowercase letters, digits and dashes; paths allow letters, digits, dots, dashes and slashes",
    );
  }
};

// A refusal of the executor, as the typed error of the operation.
const executorRefusal = (cause: string, fix: string): ExecRefusal =>
  fail("executor", cause, fix).error;

// The plan of any operation. WireGuard opens its sealed key here; a missing or unusable key is an executor refusal. A
// replica move runs its checks first: a refused check is the operation's refusal, and nothing it would change is planned.
const planFor = (
  op: Exclude<AgentOperation, OwnSteps>,
): Effect.Effect<Plan, ExecRefusal, HostServices> => {
  switch (op.op) {
    case "wireguard.apply":
      return wireguardPlan(op).pipe(
        Effect.mapError((refusal) => executorRefusal(refusal.cause, refusal.fix)),
      );
    // The Quadlet file goes once the unit stopped (bug replica-stop-keeps-unit): it is WantedBy=multi-user.target, so a reboot
    // would start the replica again. ponytail: the generated unit stays loaded until the next daemon-reload (quadlet.apply runs one).
    // A replica that never loaded has nothing to stop: only its file goes (bug refused-start-leaves-unit).
    case "replica.stop":
      return checkReplicaStop(op).pipe(
        Effect.map((found) => ({
          ...(found === "running"
            ? planOperation({ op: "service.stop", unit: op.replicaId })
            : { files: [], commands: [] }),
          removes: [`${QUADLET_DIR}/${op.replicaId}.container`],
        })),
      );
    default:
      return Effect.succeed(planOperation(op));
  }
};

// The edge config: written and reloaded by applyCaddyConfig, which restores the previous file when Caddy refuses it.
const reloadCaddy = (op: CaddyReloadOperation): Effect.Effect<void, ExecRefusal, HostServices> =>
  applyCaddyConfig(op.config).pipe(
    Effect.flatMap((applied): Effect.Effect<void, ExecRefusal> => {
      if (applied.ok) return Effect.void;
      const refusal: CaddyRefusal = applied.error;
      return Effect.fail(executorRefusal(refusal.cause, refusal.fix));
    }),
  );

// Runs one operation: its own steps, or its plan. A plan writes its files, runs its commands in order, and removes the files
// it names as ephemeral. It stops at the first non-zero exit, so a later command never runs on top of a failed earlier
// one. A refusal is the typed failure.
const execute = (
  op: AgentOperation,
): Effect.Effect<AgentOperation["op"], ExecRefusal, HostServices> =>
  Effect.gen(function* () {
    if (op.op === "caddy.reload") {
      yield* reloadCaddy(op);
      return op.op;
    }
    if (op.op === "quadlet.apply") {
      yield* applyUnit(op.unit, op.contents);
      return op.op;
    }
    if (op.op === "replica.start") {
      yield* startReplica(op);
      return op.op;
    }
    if (op.op === "disk.wipe") {
      yield* wipeState;
      return op.op;
    }
    if (op.op === "vault.provision") {
      yield* provisionVault(op).pipe(
        Effect.mapError((refusal) => executorRefusal(refusal.cause, refusal.fix)),
      );
      return op.op;
    }
    if (op.op === "secrets.deliver") {
      yield* deliverForOperation(op).pipe(
        Effect.mapError((refusal) => executorRefusal(refusal.cause, refusal.fix)),
      );
      return op.op;
    }
    if (isRestoreOperation(op)) {
      yield* runRestoreOperation(op);
      return op.op;
    }
    if (op.op === "db.create") {
      yield* createDatabase(op);
      return op.op;
    }
    if (op.op === "db.delete") {
      yield* deleteDatabase(op);
      return op.op;
    }
    if (op.op === "certificate.install") {
      yield* installCertificate(op).pipe(
        Effect.mapError((refusal) => executorRefusal(refusal.cause, refusal.fix)),
      );
      return op.op;
    }
    const plan = yield* planFor(op);
    const files = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    const writeAll = Effect.forEach(plan.files, (file) =>
      // A file with a mode (a key) is removed first: the mode applies only when a file is created, so an existing
      // file keeps its old permissions and the secret would be written under them.
      (file.mode === undefined ? Effect.void : files.remove(file.path, { force: true })).pipe(
        Effect.andThen(files.writeFileString(file.path, file.contents, { mode: file.mode })),
        Effect.catch((error) =>
          Effect.fail(
            executorRefusal(
              `${op.op} could not write ${file.path}: ${message(error)}`,
              "check that the agent user can write the target directory",
            ),
          ),
        ),
      ),
    );
    const runAll = Effect.gen(function* () {
      for (const [index, args] of plan.commands.entries()) {
        const result = yield* runner.run(args);
        // ip says "File exists", podman "already exists": the first command of a plan that may exist is then success.
        const alreadyThere =
          plan.firstMayExist === true &&
          index === 0 &&
          (result.output.includes("File exists") || result.output.includes("already exists"));
        if (result.exitCode !== 0 && !alreadyThere)
          return yield* Effect.fail(
            executorRefusal(
              `${args[0]} exited ${result.exitCode}: ${result.output.slice(0, 1000)}`,
              "read the output above; the operation is refused and nothing after it ran",
            ),
          );
      }
    });
    // Removal is best effort: the staged files sit in /run, which is tmpfs and is cleared at boot.
    const removeStaged = Effect.forEach(plan.removeAfter ?? [], (path) =>
      files.remove(path, { force: true }).pipe(Effect.ignore),
    );
    // A plan's removals are not best effort: a path that stays behind is reported as the operation's failure.
    const removeAll = Effect.forEach(plan.removes ?? [], (path) =>
      files
        .remove(path, { recursive: true, force: true })
        .pipe(
          Effect.catch((error) =>
            Effect.fail(
              executorRefusal(
                `${op.op} could not remove ${path}: ${message(error)}`,
                `check that agent-exec, running as root, can remove the path, then send ${op.op} again`,
              ),
            ),
          ),
        ),
    );
    yield* writeAll;
    yield* runAll.pipe(Effect.ensuring(removeStaged));
    yield* removeAll;
    return op.op;
  });

// Runs a program under the exec lock. Each socket connection has its own loop, so without the lock a request could check
// the host, another could change it, and this one would act on the stale check: a disk.wipe check could pass, then a
// replica.start run before the wipe removes anything. The lock covers every request, operations and queries alike: a query
// writes too (keys.provision, secrets.restore), so a query that bypassed it could write into a directory a wipe is deleting.
// ponytail: one global lock for every request; a shared read lock for the read-only queries, if replica.logs reads ever make
// an operation wait too long.
const locked = <A, E>(
  program: Effect.Effect<A, E, HostServices>,
): Effect.Effect<A, E, HostServices> =>
  Effect.gen(function* () {
    const lock = yield* ExecLock;
    return yield* lock.withPermits(1)(program);
  });

// Runs one operation under the exec lock: its check, plan and run, as one step of the host.
export const runOperation = (
  op: AgentOperation,
): Effect.Effect<AgentOperation["op"], ExecRefusal, HostServices> => locked(execute(op));

// At start: the mesh config the panel last sent is applied again (bug mesh-lost-on-reboot), so a VM rebooted with the panel off
// is back in the mesh. A VM never sent one runs nothing; a refusal is logged and agent-exec serves anyway.
export const reapplyMesh: Effect.Effect<void, never, HostServices> = Effect.gen(function* () {
  const vault = yield* SealVault;
  if (!(yield* vault.exists(WG_CONFIG_NAME).pipe(Effect.orElseSucceed(() => false)))) return;
  const config = yield* vault.open(WG_CONFIG_NAME).pipe(Effect.option);
  if (Option.isNone(config))
    return yield* Effect.logWarning("the sealed mesh config could not be opened");
  yield* runOperation({ op: "wireguard.apply", config: config.value }).pipe(
    Effect.matchEffect({
      onSuccess: () => Effect.logInfo("the mesh config was applied again at start"),
      onFailure: (refusal) =>
        Effect.logWarning(
          `the mesh config was not applied at start: ${refusal.cause}. Fix: ${refusal.fix}`,
        ),
    }),
  );
});

// Redacts every string a refusal carries, so an exact secret value never reaches the panel.
export const redactRefusal = (refusal: ExecRefusal): Effect.Effect<ExecRefusal, never, Redactor> =>
  Effect.gen(function* () {
    const redactor = yield* Redactor;
    return {
      kind: refusal.kind,
      cause: yield* redactor.text(refusal.cause),
      fix: yield* redactor.text(refusal.fix),
    };
  });

// A query is a local request from agent-net; anything else is a panel operation.
const isQuery = (request: ExecRequest): request is ExecQuery =>
  (QUERY_NAMES as ReadonlyArray<string>).includes(request.op);

// replica.logs prints container lines the redactor must hide. The redactor learns the exact secret values only when
// secrets.restore runs in this process, so a read before that could print a secret unredacted: it is refused until then.
const logsGate = (request: ExecQuery): Effect.Effect<void, ExecRefusal, SecretsRestored> =>
  Effect.gen(function* () {
    if (request.op !== "replica.logs") return;
    const secrets = yield* SecretsRestored;
    if (yield* secrets.isRestored) return;
    return yield* Effect.fail(
      executorRefusal(
        "agent-exec has not restored its secrets since it started, so its redactor does not know their values",
        "run secrets.restore first; agent-net retries the read",
      ),
    );
  });

// Runs a decoded request. An operation answers with its name; a query answers with its data. Both run under the lock, so
// the gate sees the flag as the last secrets.restore left it.
const answer = (request: ExecRequest): Effect.Effect<object, ExecRefusal, HostServices> =>
  isQuery(request)
    ? locked(logsGate(request).pipe(Effect.andThen(runQuery(request))))
    : runOperation(request).pipe(Effect.map((op) => ({ ok: true, op })));

// One socket line in, one JSON response line out. The caller owns the listener and feeds it lines.
export const handleLine = (line: string): Effect.Effect<string, never, HostServices> =>
  Effect.gen(function* () {
    const decoded = decodeRequest(line);
    if (!decoded.ok) return JSON.stringify({ ok: false, ...(yield* redactRefusal(decoded.error)) });
    return yield* answer(decoded.value).pipe(
      Effect.matchEffect({
        onFailure: (refusal) =>
          redactRefusal(refusal).pipe(Effect.map((safe) => JSON.stringify({ ok: false, ...safe }))),
        onSuccess: (reply) => Effect.succeed(JSON.stringify(reply)),
      }),
    );
  });
