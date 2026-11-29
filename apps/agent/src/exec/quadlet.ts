// Quadlet unit for one replica on this VM (ADR-004, ADR-020): the file I/O and the systemd reload. The renderer and the rules
// (renderReplicaUnit, UNIT_KEYS, unitKeyProblems, execFlagProblems) are the shared module in @scalia/contracts, which the panel
// renders with too. Values are validated, never shell-escaped.

import { unitKeyProblems } from "@scalia/contracts";
import { Effect, FileSystem } from "effect";
import { CommandRunner } from "@/exec/command";
import {
  imageLineCount,
  imageOfUnit,
  noDropIns,
  QUADLET_DIR,
  runningUnits,
  SUFFIX,
} from "@/exec/replicas";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

const refuse = (cause: string, fix: string): Refusal<"executor"> =>
  fail("executor", cause, fix).error;

// quadlet.apply: writes the unit and reloads systemd. A unit must carry exactly one Image= line in the form Image=<value>,
// and it is refused before anything is written otherwise: systemd and this agent would not agree on which image runs. Every
// key must be in UNIT_KEYS too, so a Mount= or another key that runs an image or a command is refused before the write.
// A unit that runs is refused too: its Restart=always copy restarts from the reloaded unit, so the next crash would start the
// new command with no signature check. A drop-in for the unit is refused for the same reason, at the reload.
// A reload that fails puts the previous file back (or removes the new one when there was none), so the unit that systemd
// keeps is the one on disk. replica.start reloads again before it starts a copy, so the file it verified is the one run.
export const applyUnit = (
  unit: string,
  contents: string,
): Effect.Effect<void, Refusal<"executor">, CommandRunner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (imageOfUnit(contents) === undefined)
      return yield* Effect.fail(
        refuse(
          `${unit} has ${imageLineCount(contents)} Image= line(s); a unit must have exactly one, in the form Image=<reference>`,
          "send quadlet.apply with one Image= line that names the image by digest, then send it again",
        ),
      );
    const problems = unitKeyProblems(contents);
    if (problems.length > 0)
      return yield* Effect.fail(
        refuse(
          `${unit} carries lines outside the allow-list of a replica unit: ${problems.join(", ")}`,
          "remove those lines: a replica unit carries only the keys in UNIT_KEYS (packages/contracts/src/replica-unit.ts), then send quadlet.apply again",
        ),
      );
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    if ((yield* runningUnits).includes(unit))
      return yield* Effect.fail(
        refuse(
          `${unit} runs on this VM: a running unit restarts from the reloaded file, so its next crash would start the new command with no signature check`,
          "stop the replica first (replica.stop, or service.stop of its unit), then send quadlet.apply again; or give the new unit a new name",
        ),
      );
    yield* noDropIns(unit);
    const path = `${QUADLET_DIR}/${unit}${SUFFIX}`;
    // The old bytes are kept in memory before the write, so a failed reload can put them back.
    const present = yield* fs
      .exists(path)
      .pipe(
        Effect.mapError(() =>
          refuse(
            `could not check whether ${path} exists`,
            "check that agent-exec, running as root, can read the unit directory, then send quadlet.apply again",
          ),
        ),
      );
    const previous = present
      ? yield* fs
          .readFileString(path)
          .pipe(
            Effect.mapError(() =>
              refuse(
                `could not read the current ${path}`,
                "check that agent-exec, running as root, can read the unit directory, then send quadlet.apply again",
              ),
            ),
          )
      : undefined;
    yield* fs
      .writeFileString(path, contents)
      .pipe(
        Effect.mapError((error) =>
          refuse(
            `could not write ${path}: ${message(error)}`,
            "check that the agent user can write the unit directory",
          ),
        ),
      );
    const reload = yield* runner.run(["systemctl", "daemon-reload"]);
    if (reload.exitCode === 0) return;
    const restore =
      previous === undefined
        ? fs.remove(path, { force: true })
        : fs.writeFileString(path, previous);
    const restored = yield* restore.pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    );
    return yield* Effect.fail(
      refuse(
        `systemctl daemon-reload exited ${reload.exitCode}: ${reload.output.slice(0, 1000)}; ${
          restored
            ? "the previous unit file is back in place"
            : `${path} could not be restored and holds the new contents`
        }`,
        restored
          ? "read the output above, fix the unit or systemd, then send quadlet.apply again"
          : `put the previous contents back into ${path} by hand before any operation runs on this unit`,
      ),
    );
  });
