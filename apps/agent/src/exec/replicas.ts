// The replicas that actually run on this host (T029, ADR-004). A replica is a Quadlet unit: quadlet.apply installs
// <unit>.container under QUADLET_DIR, and systemd runs <unit>.service. The list is read from the host (the installed units
// and systemctl), not kept in memory, so a restarted agent sees what really runs. It runs in agent-exec, and agent-net
// asks for it over the exec socket (the replicas.list query).

import { DATABASE_UNIT_PREFIX, REPLICA_DESCRIPTION } from "@scalia/contracts";
import { Effect, FileSystem } from "effect";
import { CommandRunner } from "@/exec/command";
import type { Refusal, Replica } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

// Where the Quadlet units are installed. Only agent-exec writes here.
export const QUADLET_DIR = "/etc/containers/systemd";

const UNIT = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Any line that names the Image key, indented or not: a unit with two such lines is refused, whatever each one says.
const IMAGE_KEY = /^\s*Image\s*=/;
const IMAGE_LINE = /^Image=(\S+)$/;
export const SUFFIX = ".container";

// The description renderReplicaUnit writes into every replica unit: how a loaded replica is told from another service.
// The description the renderer writes (packages/contracts/src/replica-unit.ts): one definition, re-exported here.
export { REPLICA_DESCRIPTION };

// Whether a unit text is a replica's: its Description= line starts with the marker renderReplicaUnit writes. The agent's own
// Quadlet services and the operator's units carry an image too (bug agent-units-listed-as-replicas).
const isReplicaUnit = (text: string): boolean =>
  text.split("\n").some((line) => line.startsWith(`Description=${REPLICA_DESCRIPTION}`));

// How many Image= lines a unit text has, in any form. A Quadlet unit runs one image; the agent reads an image only when
// there is exactly one such line, because it cannot tell which of several systemd would run.
export const imageLineCount = (text: string): number =>
  text.split("\n").filter((line) => IMAGE_KEY.test(line)).length;

// The image a Quadlet unit runs, read from its text. Undefined when the unit has no Image line, more than one, or its one
// line is not the exact form Image=<reference>.
export const imageOfUnit = (text: string): string | undefined => {
  if (imageLineCount(text) !== 1) return undefined;
  return text
    .split("\n")
    .find((line) => IMAGE_KEY.test(line))
    ?.match(IMAGE_LINE)?.[1];
};

// The systemd state of each unit among `names`: one systemctl is-active for them, one line per unit in argument order. A
// systemctl that cannot run is a refusal, not "none active": its exit code alone does not tell, since is-active exits
// non-zero when any unit is inactive.
export const unitStates = (
  names: ReadonlyArray<string>,
): Effect.Effect<
  ReadonlyArray<{ readonly name: string; readonly state: string }>,
  Refusal<"executor">,
  CommandRunner
> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    if (names.length === 0) return [];
    const reply = yield* runner.run([
      "systemctl",
      "is-active",
      ...names.map((name) => `${name}.service`),
    ]);
    const lines = reply.output.split("\n");
    if (reply.exitCode === -1 || lines.length < names.length)
      return yield* Effect.fail(
        fail(
          "executor",
          `systemctl could not report the state of the units: ${reply.output.slice(0, 1000)}`,
          "check that systemctl runs on this VM as root, then send the operation again",
        ).error,
      );
    return names.map((name, index) => ({ name, state: lines[index]?.trim() ?? "" }));
  });

// The installed units: the names of the <unit>.container files whose names are valid unit names.
const installedUnitNames: Effect.Effect<
  ReadonlyArray<string>,
  never,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* fs.readDirectory(QUADLET_DIR).pipe(Effect.orElseSucceed((): string[] => []));
  return files
    .filter((file) => file.endsWith(SUFFIX))
    .map((file) => file.slice(0, -SUFFIX.length))
    .filter((name) => UNIT.test(name));
});

// The states that mean a unit is stopped. Every other state, including one this list does not name, counts as running:
// activating is a Restart=always unit in its restart backoff, which still has its copy loaded; failing closed is the safe side
// for the checks that refuse a move or a wipe.
const STOPPED_STATES: ReadonlySet<string> = new Set(["inactive", "failed"]);

// The services systemd reports as active, activating, deactivating or reloading, by name. Their files and descriptions are not
// read here: generatedServices decides which of them are replicas. Fails closed: a systemctl that cannot answer is a refusal.
const activeServiceNames: Effect.Effect<
  ReadonlyArray<string>,
  Refusal<"executor">,
  CommandRunner
> = Effect.gen(function* () {
  const runner = yield* CommandRunner;
  const reply = yield* runner.run([
    "systemctl",
    "list-units",
    "--type=service",
    "--state=active,activating,deactivating,reloading",
    "--plain",
    "--no-legend",
    "--no-pager",
  ]);
  if (reply.exitCode !== 0)
    return yield* Effect.fail(
      fail(
        "executor",
        `systemctl could not list the active units: ${reply.output.slice(0, 1000)}`,
        "check that systemctl runs on this VM as root, then send the operation again",
      ).error,
    );
  // --plain prints UNIT LOAD ACTIVE SUB, then the description. Only the unit name is read.
  return reply.output.split("\n").flatMap((line) => {
    const unit = line.trim().split(/\s+/)[0] ?? "";
    const name = unit.endsWith(".service") ? unit.slice(0, -".service".length) : "";
    return UNIT.test(name) ? [name] : [];
  });
});

// The fragment path of a unit systemd generated from a Quadlet file: generator output, /run/systemd/generator or its .late copy.
const GENERATED_FRAGMENT = /^\/run\/systemd\/generator(\.late)?\/[^/]+\.service$/;

// The replica units among the active services: a loaded unit is a replica when systemd generated it from a Quadlet file, whatever
// its description says. A name cannot tell (sshd matches the name pattern too), and a description can be changed, so neither
// decides. A unit whose file was removed keeps its fragment path until systemd reloads, so it still counts while it runs.
const generatedServices = (
  names: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, Refusal<"executor">, CommandRunner> =>
  Effect.gen(function* () {
    if (names.length === 0) return [];
    const runner = yield* CommandRunner;
    const reply = yield* runner.run([
      "systemctl",
      "show",
      "-p",
      "Id",
      "-p",
      "FragmentPath",
      ...names.map((name) => `${name}.service`),
    ]);
    if (reply.exitCode !== 0)
      return yield* Effect.fail(
        fail(
          "executor",
          `systemctl could not show the fragments of the active units: ${reply.output.slice(0, 1000)}`,
          "check that systemctl runs on this VM as root, then send the operation again",
        ).error,
      );
    // One block per unit: its Id= line, then its FragmentPath= line. A unit with no fragment has an empty FragmentPath.
    const replicas: string[] = [];
    let id = "";
    for (const line of reply.output.split("\n")) {
      if (line.startsWith("Id=")) id = line.slice("Id=".length).trim();
      else if (
        line.startsWith("FragmentPath=") &&
        GENERATED_FRAGMENT.test(line.slice("FragmentPath=".length).trim()) &&
        id.endsWith(".service")
      )
        replicas.push(id.slice(0, -".service".length));
    }
    return replicas;
  });

// The names of the replica units that are not stopped: the installed units systemd reports as not inactive or failed, and the
// loaded replica units with no file. A unit that is loaded counts for the checks of replica.start, replica.stop, quadlet.apply
// and disk.wipe even when its file is not one this agent can read, so those checks use this list rather than listReplicas.
export const runningUnits: Effect.Effect<
  ReadonlyArray<string>,
  Refusal<"executor">,
  FileSystem.FileSystem | CommandRunner
> = Effect.gen(function* () {
  const states = yield* unitStates(yield* installedUnitNames);
  const installed = states
    .filter((unit) => !STOPPED_STATES.has(unit.state))
    .map((unit) => unit.name);
  const generated = yield* generatedServices(yield* activeServiceNames);
  return [...new Set([...installed, ...generated])];
});

// The directories systemd reads the drop-ins of a unit from: the unit paths, and the generator paths a Quadlet unit is generated
// into. A drop-in changes the unit a daemon-reload loads, and with Restart=always the next crash starts that changed unit.
const DROP_IN_ROOTS: ReadonlyArray<string> = [
  "/etc/systemd/system",
  "/run/systemd/system",
  "/usr/lib/systemd/system",
  "/run/systemd/generator",
  "/run/systemd/generator.late",
];
const dropInDirsOf = (unit: string): ReadonlyArray<string> =>
  DROP_IN_ROOTS.flatMap((root) => [`${root}/${unit}.service.d`, `${root}/${unit}.d`]);

// Refuses when a drop-in directory exists for the unit, before anything reloads systemd. A directory that cannot be checked is
// refused too: the unit is not known to be plain.
export const noDropIns = (
  unit: string,
): Effect.Effect<void, Refusal<"executor">, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const found = yield* Effect.forEach(
      dropInDirsOf(unit),
      (dir) =>
        fs.exists(dir).pipe(
          Effect.map((present): string[] => (present ? [dir] : [])),
          Effect.mapError(
            () =>
              fail(
                "executor",
                `could not check whether the drop-in directory ${dir} exists`,
                "check that agent-exec, running as root, can read /etc/systemd and /run/systemd, then send the operation again",
              ).error,
          ),
        ),
      { concurrency: "unbounded" },
    );
    const dirs = found.flat();
    if (dirs.length === 0) return;
    return yield* Effect.fail(
      fail(
        "executor",
        `systemd reads drop-ins for ${unit}.service from ${dirs.join(", ")}`,
        "remove those drop-in directories and their files, then send the operation again: a drop-in would load at the next crash",
      ).error,
    );
  });

// The replicas: the installed units that carry exactly one Image line, and that systemd reports active. Only "active"
// counts here: this list reports what serves, and a unit in restart backoff is not reported as one.
export const listReplicas: Effect.Effect<
  ReadonlyArray<Replica>,
  Refusal<"executor">,
  FileSystem.FileSystem | CommandRunner
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* fs.readDirectory(QUADLET_DIR).pipe(Effect.orElseSucceed((): string[] => []));
  const installed = yield* Effect.forEach(
    // A managed database (db.create) is a Quadlet unit too, but not a replica: the panel tracks it apart.
    files.filter((file) => file.endsWith(SUFFIX) && !file.startsWith(DATABASE_UNIT_PREFIX)),
    (file) => {
      const name = file.slice(0, -SUFFIX.length);
      return fs.readFileString(`${QUADLET_DIR}/${file}`).pipe(
        Effect.map((text) => {
          const image = imageOfUnit(text);
          return UNIT.test(name) && image !== undefined && isReplicaUnit(text)
            ? { id: name, image }
            : undefined;
        }),
        Effect.orElseSucceed(() => undefined),
      );
    },
    { concurrency: "unbounded" },
  ).pipe(Effect.map((units) => units.flatMap((unit) => (unit === undefined ? [] : [unit]))));
  const states = yield* unitStates(installed.map((unit) => unit.id));
  const active = new Set(states.filter((unit) => unit.state === "active").map((unit) => unit.name));
  return installed.filter((unit) => active.has(unit.id));
});
