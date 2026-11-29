// The checks and the start of replica.start, and the check of replica.stop (T074): the first and second half of a
// make-before-break move. Each check is a refusal with a cause and a fix, and runs before anything changes on the host.
// replica.stop is planned as service.stop of the replica's installed unit; replica.start is startReplica below.

import {
  execFlagProblems,
  type ReplicaStartOperation,
  type ReplicaStopOperation,
  unitKeyProblems,
} from "@scalia/contracts";
import { Effect, FileSystem, type Path } from "effect";
import { CommandRunner } from "@/exec/command";
import {
  imageLineCount,
  imageOfUnit,
  noDropIns,
  QUADLET_DIR,
  runningUnits,
  SUFFIX,
} from "@/exec/replicas";
import { cosignCheck, PINNED_IMAGE, verifyImageSignature } from "@/exec/verify-image";
import type { Refusal } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

export type OpRefusal = Refusal<"executor">;
type Services = CommandRunner | FileSystem.FileSystem | Path.Path;

// The organization's signing keys: one PEM public key per *.pub file. Provisioning writes them; the image ships none.
export const TRUST_DIR = "/etc/scalia/trust";

const refuse = (cause: string, fix: string): OpRefusal => fail("executor", cause, fix).error;

const runningHere = (replicaId: string) =>
  runningUnits.pipe(Effect.map((running) => running.includes(replicaId)));

// The reference the local podman store holds for a digest (repository@sha256:<digest>), or undefined when it holds none.
// The store is root's (agent-exec runs the Quadlet units as root), so podman runs as root here.
export const storedReference = (
  digest: string,
): Effect.Effect<string | undefined, OpRefusal, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    // Every repo digest of every image: an image pulled by a digest its manifest does not carry is listed under that digest.
    const listed = yield* runner.run(["podman", "images", "--format", "{{.RepoDigests}}"]);
    if (listed.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `podman could not list the image store: ${listed.output.slice(0, 1000)}`,
          "check that podman runs on this VM as root, then send replica.start again",
        ),
      );
    // The listing prints each image's repo digests in brackets, space-separated: each token is one reference.
    return listed.output
      .split(/[\s[\]]+/)
      .find((token) => token.endsWith(`@${digest}`) && PINNED_IMAGE.test(token));
  });

// The text of the installed unit of a replica, or undefined when no unit is installed for it.
const installedText = (replicaId: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = `${QUADLET_DIR}/${replicaId}${SUFFIX}`;
    const present = yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));
    if (!present) return undefined;
    return yield* fs
      .readFileString(path)
      .pipe(Effect.orElseSucceed((): string | undefined => undefined));
  });

// The organization's trusted public keys: the non-empty *.pub files of TRUST_DIR.
const trustedKeys = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* fs.readDirectory(TRUST_DIR).pipe(Effect.orElseSucceed((): string[] => []));
  const keys = yield* Effect.forEach(
    files.filter((file) => file.endsWith(".pub")),
    (file) => fs.readFileString(`${TRUST_DIR}/${file}`).pipe(Effect.orElseSucceed(() => "")),
    { concurrency: "unbounded" },
  );
  return keys.filter((key) => key.trim() !== "");
});

// systemctl cat prints a header line, `# <path>`, before the text of each file systemd loads for the unit. The generated
// unit is one of them; a drop-in is another.
const FILE_HEADER = /^# (\/\S+)$/;
// An Exec key of a unit, in any spacing around the `=`. A line that ends in a backslash continues its value on the next line.
const EXEC_KEY = /^\s*(Exec[A-Za-z]*)\s*=(.*)$/;
const CONTINUED = /\\\s*$/;
// The Exec keys Quadlet adds to a replica for cleanup, and the only values they may have: a removal, or podman rm. Neither
// starts a container, so an image cannot run through them.
// The cleanup keys Quadlet writes: they only remove the container (podman rm), so they run nothing the image did not start.
const CLEANUP_KEYS: ReadonlySet<string> = new Set(["ExecStartPre", "ExecStop", "ExecStopPost"]);
const CLEANUP = /^-?(\/usr)?\/bin\/(rm|podman rm)\s/;
// Keys that must not appear in a loaded unit at all: Mount= and Rootfs= bring in an image or a directory that replica.start
// did not verify, AddDevice= a host device, and Volume= a mount the unit file does not own.
const REFUSED_LOADED_KEY = /^\s*(Mount|Rootfs|AddDevice|Volume)\s*=/;

// The value of each Exec key, continuation lines included, with the key it belongs to.
const execValues = (
  text: string,
): ReadonlyArray<{ readonly key: string; readonly value: string }> => {
  const values: Array<{ key: string; value: string }> = [];
  let continued = false;
  let current: string | undefined;
  for (const line of text.split("\n")) {
    if (!continued) {
      const exec = EXEC_KEY.exec(line);
      current = exec?.[1];
      if (exec !== null && current !== undefined)
        values.push({ key: current, value: exec[2] ?? "" });
    } else if (current !== undefined) {
      values.push({ key: current, value: line });
    }
    continued = CONTINUED.test(line);
  }
  return values;
};

const tokensOf = (value: string): string[] => value.split(/\s+/).filter((token) => token !== "");

type Problem = { readonly cause: string; readonly fix: string };

// The checks on the command systemd runs for a replica: `starts` are the tokens of its ExecStart, `others` those of its other
// Exec keys (the cleanup lines). A token that names another image, mounts one, or carries a podman flag no key of the replica
// allows is a problem, and the reference must be named exactly once in ExecStart. The flags are checked by execFlagProblems,
// the same rules as the keys that write them. Shared by the text systemctl cat prints and the argv systemctl show prints.
const commandProblem = (
  starts: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  replicaId: string,
  reference: string,
): Problem | undefined => {
  const foreign = [...starts, ...others].filter(
    (token) =>
      token.includes("type=image") ||
      token.startsWith("--mount") ||
      token.startsWith("--rootfs") ||
      (token.includes("@sha256:") && token !== reference),
  );
  if (foreign.length > 0)
    return {
      cause: `systemd's unit of ${replicaId} runs ${foreign.join(", ")}, not ${reference}`,
      fix: "the unit systemd loaded is not the verified one: send quadlet.apply with the image that replica.start names, then send replica.start again",
    };
  const copies = starts.filter((token) => token === reference).length;
  if (copies !== 1)
    return {
      cause:
        copies === 0
          ? `systemd's unit of ${replicaId} runs no image, not ${reference}`
          : `systemd's unit of ${replicaId} names ${reference} ${copies} times, not once`,
      fix: "the unit systemd loaded is not the verified one: send quadlet.apply with the image that replica.start names, then send replica.start again",
    };
  const flags = execFlagProblems(starts);
  if (flags.length > 0)
    return {
      cause: `systemd's unit of ${replicaId} runs ${flags.join(", ")}, which the replica's keys do not allow`,
      fix: "the unit systemd loaded is not the verified one: remove the Quadlet line or the drop-in that writes that flag, send quadlet.apply, then send replica.start again",
    };
  return undefined;
};

// systemctl cat also prints the Quadlet source of the unit in an [X-Container] section. systemd does not run those keys: they are
// the installed file's, and quadlet.apply has checked them against UNIT_KEYS. The loaded-unit checks read the keys systemd runs.
const runnableText = (text: string): string => {
  let inSource = false;
  return text
    .split("\n")
    .filter((line) => {
      const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (header !== null) inSource = header[1] === "X-Container";
      return !inSource;
    })
    .join("\n");
};

// What is wrong with the unit systemd loaded for a replica, or undefined when it is the verified unit: one generated file
// and no other, no key that brings in an image or a device, Exec keys that only remove or run the reference, and a command
// that commandProblem accepts. A token that names another image, or mounts one, is a refusal.
const loadedProblem = (text: string, replicaId: string, reference: string): Problem | undefined => {
  const unit = `${replicaId}.service`;
  const files = text.split("\n").flatMap((line) => {
    const header = FILE_HEADER.exec(line);
    return header === null ? [] : [header[1] ?? ""];
  });
  const generated = [`/run/systemd/generator/${unit}`, `/run/systemd/generator.late/${unit}`];
  if (files.length === 0)
    return {
      cause: `systemctl cat printed no file for ${unit}`,
      fix: "check the unit with systemctl cat, then send replica.start again",
    };
  if (files.length !== 1 || !generated.includes(files[0] ?? ""))
    return {
      cause: `systemd loads ${files.join(", ")} for ${unit}, not only its generated unit`,
      fix: "remove the drop-in or the extra unit file, run systemctl daemon-reload, then send replica.start again",
    };
  const running = runnableText(text);
  const refused = running.split("\n").find((line) => REFUSED_LOADED_KEY.test(line));
  if (refused !== undefined) {
    const key = REFUSED_LOADED_KEY.exec(refused)?.[1] ?? "";
    return {
      cause: `systemd's unit of ${replicaId} carries a ${key}= line, which can run an image or a device that replica.start did not verify`,
      fix: "the unit systemd loaded is not the verified one: remove that line from the unit file, send quadlet.apply, then send replica.start again",
    };
  }
  const execs = execValues(running);
  const badExec = execs.find(
    ({ key, value }) => key !== "ExecStart" && !(CLEANUP_KEYS.has(key) && CLEANUP.test(value)),
  );
  if (badExec !== undefined)
    return {
      cause: `systemd's unit of ${replicaId} carries ${badExec.key}, which runs a command the verification did not check`,
      fix: "the unit systemd loaded is not the verified one: remove the drop-in or the Quadlet line that adds the command, then send replica.start again",
    };
  const starts = execs
    .filter(({ key }) => key === "ExecStart")
    .flatMap(({ value }) => tokensOf(value));
  const others = execs
    .filter(({ key }) => key !== "ExecStart")
    .flatMap(({ value }) => tokensOf(value));
  return commandProblem(starts, others, replicaId, reference);
};

// The properties of the unit that can run a command or change what runs. systemctl show prints each one; an empty value means none.
const SHOW_PROPERTIES: ReadonlyArray<string> = [
  "ExecStart",
  "ExecStartPre",
  "ExecStartPost",
  "ExecStop",
  "ExecStopPost",
  "ExecCondition",
  "ExecReload",
  "DropInPaths",
  "Environment",
];
const SHOW_LINE = /^(Exec[A-Za-z]*|DropInPaths|Environment)=(.*)$/;
// The argv of one Exec value in systemctl show: `{ path=... ; argv[]=<command> ; ignore_errors=... ; ... }`.
const SHOW_ARGV = /argv\[\]=(.*?) ;/;

// What systemd runs for the unit, as systemctl show reports it: ExecStart runs the reference and nothing else, the cleanup
// lines (ExecStartPre, ExecStopPost) remove files or run podman rm, and no other Exec key, drop-in or environment is set. The
// read before the start and the read after it use these rules, so a unit that differs is refused in either. A read that
// cannot be made is a problem: the unit's command is then unknown.
const showProblem = (shown: string, replicaId: string, reference: string): Problem | undefined => {
  const set = shown.split("\n").flatMap((line) => {
    const entry = SHOW_LINE.exec(line);
    const value = entry?.[2]?.trim() ?? "";
    return entry === null || value === "" ? [] : [{ key: entry[1] ?? "", value }];
  });
  const dropIn = set.find(({ key }) => key === "DropInPaths");
  if (dropIn !== undefined)
    return {
      cause: `systemd loaded drop-ins for ${replicaId}.service: ${dropIn.value}`,
      fix: "the replica runs a unit that is not the verified one: remove the drop-ins, send quadlet.apply, then send replica.start again",
    };
  // Quadlet makes systemd set one variable on every replica unit: its own unit name. Any other variable is not verified.
  const ownName = `PODMAN_SYSTEMD_UNIT=${replicaId}.service`;
  const environment = set.find(
    ({ key, value }) =>
      key === "Environment" && value.split(/\s+/).some((item) => item !== "" && item !== ownName),
  );
  if (environment !== undefined)
    return {
      cause: `systemd sets an environment on ${replicaId}.service: ${environment.value}`,
      fix: "the unit systemd loaded is not the verified one: remove the drop-in or the line that sets it (a replica's environment is its Container keys), send quadlet.apply, then send replica.start again",
    };
  const execs: Array<{ readonly key: string; readonly argv: string }> = [];
  for (const { key, value } of set) {
    if (!key.startsWith("Exec")) continue;
    const argv = SHOW_ARGV.exec(value)?.[1];
    if (argv === undefined)
      return {
        cause: `systemctl show printed no command for ${key} of ${replicaId}.service`,
        fix: "check the unit with systemctl status; the replica is stopped until its command can be read, then send replica.start again",
      };
    execs.push({ key, argv });
  }
  if (!execs.some(({ key }) => key === "ExecStart"))
    return {
      cause: `systemctl show printed no command for ${replicaId}.service`,
      fix: "check the unit with systemctl status; the replica is stopped until its command can be read, then send replica.start again",
    };
  const stray = execs.find(
    ({ key, argv }) => key !== "ExecStart" && !(CLEANUP_KEYS.has(key) && CLEANUP.test(argv)),
  );
  if (stray !== undefined)
    return {
      cause: `systemd's unit of ${replicaId} carries ${stray.key}, which runs a command the verification did not check`,
      fix: "the unit systemd loaded is not the verified one: remove the drop-in or the Quadlet line that adds the command, then send replica.start again",
    };
  const starts = execs
    .filter(({ key }) => key === "ExecStart")
    .flatMap(({ argv }) => tokensOf(argv));
  const cleanup = execs
    .filter(({ key }) => key !== "ExecStart")
    .flatMap(({ argv }) => tokensOf(argv));
  return commandProblem(starts, cleanup, replicaId, reference);
};

// systemctl show of the unit, checked by showProblem. Runs before the start (a unit that differs is never started) and after it
// (a unit that changed by then is stopped). A show that cannot run is a problem: the command is then unknown.
const checkShown = (
  replicaId: string,
  reference: string,
): Effect.Effect<Problem | undefined, never, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const unit = `${replicaId}.service`;
    const shown = yield* runner.run([
      "systemctl",
      "show",
      ...SHOW_PROPERTIES.flatMap((property) => ["-p", property]),
      unit,
    ]);
    if (shown.exitCode !== 0)
      return {
        cause: `systemctl show ${unit} exited ${shown.exitCode}: ${shown.output.slice(0, 1000)}`,
        fix: "check the unit with systemctl status; the replica is stopped until its command can be read, then send replica.start again",
      };
    return showProblem(shown.output, replicaId, reference);
  });

// The signature check (FR-037): cosign verifies the reference against each trusted key. verifyImageSignature is the
// Promise port of that check, so the cosign program runs here with the services of this operation (Effect.context). A
// check that cannot finish is reported by verifyImageSignature as verifier_failed, with the fix the failure carries.
const verifySignature = (reference: string, keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<Services>();
    const outcome = yield* Effect.promise(() =>
      verifyImageSignature({
        digestReference: reference,
        organizationKeys: keys,
        verifier: (check) =>
          Effect.runPromise(
            cosignCheck(check.digestReference, check.key).pipe(Effect.provideContext(services)),
          ),
      }),
    );
    if (!outcome.ok) return yield* Effect.fail(refuse(outcome.error.cause, outcome.error.fix));
  });

// The file-level checks of replica.start: the replica must not run here, its image must be in the store and in the
// installed unit, the unit must name exactly that image once and carry only the keys of UNIT_KEYS, and the image must
// verify against a trusted key. Returns the verified reference. Nothing on the host changes here.
export const checkReplicaStart = (
  op: ReplicaStartOperation,
): Effect.Effect<string, OpRefusal, Services> =>
  Effect.gen(function* () {
    if (yield* runningHere(op.replicaId))
      return yield* Effect.fail(
        refuse(
          `replica ${op.replicaId} already runs on this VM`,
          "nothing to start; stop the copy on the VM that gives it up with replica.stop, not this one",
        ),
      );
    const reference = yield* storedReference(op.imageDigest);
    if (reference === undefined)
      return yield* Effect.fail(
        refuse(
          `image ${op.imageDigest} is not in the image store of this VM`,
          "pull the image onto this VM by its digest so the local podman store holds it, then send replica.start again",
        ),
      );
    const text = yield* installedText(op.replicaId);
    if (text === undefined)
      return yield* Effect.fail(
        refuse(
          `no unit for replica ${op.replicaId} is installed on this VM`,
          "send quadlet.apply for the replica first, then replica.start",
        ),
      );
    const unit = imageOfUnit(text);
    if (unit === undefined)
      return yield* Effect.fail(
        refuse(
          `the unit of ${op.replicaId} does not have exactly one well-formed Image= line (${imageLineCount(text)} found)`,
          "send quadlet.apply with one Image= line that names the image by digest, then send replica.start again",
        ),
      );
    if (unit !== reference)
      return yield* Effect.fail(
        refuse(
          `the installed unit of ${op.replicaId} runs ${unit}, not ${reference}`,
          "send quadlet.apply with the image that replica.start names, then send replica.start again",
        ),
      );
    const problems = unitKeyProblems(text);
    if (problems.length > 0)
      return yield* Effect.fail(
        refuse(
          `the installed unit of ${op.replicaId} carries lines outside the allow-list: ${problems.join(", ")}`,
          "send quadlet.apply with a unit that carries only the keys of a replica, then send replica.start again",
        ),
      );
    yield* addressFree(op.replicaId, text);
    yield* verifySignature(reference, yield* trustedKeys);
    return reference;
  });

// The replica's address (its unit's IP= line) must not be one another running replica's installed unit holds (bug
// replica-duplicate-ip): Podman 4.9 starts a second container on a static address in use, and ARP then flaps between the two.
// The panel gives live replicas distinct addresses, so only a unit left by an old release can match.
const unitAddress = (text: string): string | undefined =>
  text
    .split("\n")
    .find((line) => line.startsWith("IP="))
    ?.slice("IP=".length)
    .trim();
const addressFree = (replicaId: string, text: string) =>
  Effect.gen(function* () {
    const address = unitAddress(text);
    if (address === undefined) return;
    for (const other of yield* runningUnits) {
      if (other === replicaId) continue;
      const otherText = yield* installedText(other);
      if (otherText !== undefined && unitAddress(otherText) === address)
        return yield* Effect.fail(
          refuse(
            `address ${address} of ${replicaId} is held by the running replica ${other}`,
            `stop ${other} with replica.stop (a unit left by an old release), then send replica.start again`,
          ),
        );
    }
  });

// replica.start, run in this order under the exec lock: the file-level checks and the signature (checkReplicaStart); no drop-in
// for the unit, since the reload below would load it; a daemon-reload, so systemd generates the unit from the file that was
// verified; a read of the unit systemd loaded (systemctl cat), checked by loadedProblem; a second read right before the start,
// which must match the first, since an out-of-band daemon-reload between the reads would change what runs; a systemctl show of
// every key that can run code, checked by showProblem, so a differing unit is refused before anything starts; then the start,
// and a second show after it, which stops the unit when it differs (a drop-in can appear between the two reads).
export const startReplica = (op: ReplicaStartOperation): Effect.Effect<void, OpRefusal, Services> =>
  Effect.gen(function* () {
    const reference = yield* checkReplicaStart(op);
    const runner = yield* CommandRunner;
    const unit = `${op.replicaId}.service`;
    yield* noDropIns(op.replicaId);
    const reload = yield* runner.run(["systemctl", "daemon-reload"]);
    if (reload.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `systemctl daemon-reload exited ${reload.exitCode}: ${reload.output.slice(0, 1000)}`,
          "read the output above; the replica is not started",
        ),
      );
    const loaded = yield* runner.run(["systemctl", "cat", unit]);
    if (loaded.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `systemd cannot show ${unit}: ${loaded.output.slice(0, 1000)}`,
          "check the unit with systemctl status, then send replica.start again",
        ),
      );
    const problem = loadedProblem(loaded.output, op.replicaId, reference);
    if (problem !== undefined) return yield* Effect.fail(refuse(problem.cause, problem.fix));
    const again = yield* runner.run(["systemctl", "cat", unit]);
    if (again.exitCode !== 0 || again.output !== loaded.output)
      return yield* Effect.fail(
        refuse(
          `the unit systemd loads for ${op.replicaId} changed between two reads, so the checked unit is not the one that would start`,
          "another step reloaded systemd while replica.start ran: send replica.start again so the check runs on the current unit",
        ),
      );
    // What systemd would start, read before the start: a unit that differs is refused with nothing run.
    const before = yield* checkShown(op.replicaId, reference);
    if (before !== undefined) return yield* Effect.fail(refuse(before.cause, before.fix));
    const started = yield* runner.run(["systemctl", "start", unit]);
    if (started.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `systemctl start ${unit} exited ${started.exitCode}: ${started.output.slice(0, 1000)}`,
          "read the output above; the replica did not start",
        ),
      );
    // What runs now, as systemd started it: a mismatch stops the unit, so the copy that does not match never serves.
    const shownProblem = yield* checkShown(op.replicaId, reference);
    // A unit that is not active now restarts or failed right after its start (Restart=always): the start exited 0 all the same.
    const settled =
      shownProblem === undefined
        ? (yield* runner.run(["systemctl", "is-active", unit])).output.trim()
        : "active";
    if (shownProblem === undefined && settled === "active") return;
    const stopped = yield* runner.run(["systemctl", "stop", unit]);
    const stoppedNote =
      stopped.exitCode === 0
        ? `${unit} was stopped`
        : `${unit} could not be stopped (systemctl stop exited ${stopped.exitCode})`;
    if (shownProblem === undefined)
      return yield* Effect.fail(
        refuse(
          `${unit} is ${settled || "not known to systemd"} after its start, so the replica does not stay up; ${stoppedNote}`,
          `read the unit's journal (journalctl -u ${unit}); the replica is not running`,
        ),
      );
    return yield* Effect.fail(
      refuse(
        `${shownProblem.cause}; ${stoppedNote}`,
        stopped.exitCode === 0
          ? shownProblem.fix
          : `${shownProblem.fix}; stop ${unit} by hand first (systemctl stop ${unit})`,
      ),
    );
  });

// replica.stop: the replica must run here. A copy that is not here is refused, so a retry is visible, not a no-op.
// What replica.stop finds: a running unit, or only its Quadlet file. A start refused before it loaded the unit (the signature
// check) leaves the file, which is WantedBy=multi-user.target: the stop removes it, or a reboot starts the copy unchecked (bug
// refused-start-leaves-unit). Neither: refused. A file that cannot be checked counts as absent, so the stop is refused.
export const checkReplicaStop = (
  op: ReplicaStopOperation,
): Effect.Effect<"running" | "installed", OpRefusal, Services> =>
  Effect.gen(function* () {
    if (yield* runningHere(op.replicaId)) return "running";
    const fs = yield* FileSystem.FileSystem;
    const installed = yield* fs
      .exists(`${QUADLET_DIR}/${op.replicaId}${SUFFIX}`)
      .pipe(Effect.orElseSucceed(() => false));
    if (installed) return "installed";
    return yield* Effect.fail(
      refuse(
        `replica ${op.replicaId} does not run on this VM`,
        "the copy is already stopped or was never started here; check the replica's place with the panel",
      ),
    );
  });
