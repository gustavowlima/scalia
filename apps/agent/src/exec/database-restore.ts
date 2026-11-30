// Point-in-time restore of a managed database (T068). Everything runs in the database's own image, read from its unit, with the
// source's pgBackRest config and secrets, so the repo, the credential and the cipher are the ones the backups were written with.
// The restored copy lives in its own volume, scalia-db-<restore>, beside the database's; nothing touches the running database
// until pitr.switch.
//   pitr.restore  one-shot containers: create PGDATA in the new volume, then pgBackRest restores to the target and promotes.
//   pitr.start    the copy runs as scalia-restore-<restore> with no WAL archiving, so it never writes to the repo. It is on podman's
//                 default network, not on a pair bridge and with no published port: recovery fetches WAL from the repo, and
//                 no replica can reach it.
//   pitr.check    passes once the copy answers and is out of recovery.
//   pitr.switch   the copy stops, the unit is pointed at the restored volume and restarted, and a full backup is taken: the
//                 new timeline's base. The previous volume is kept.
//   pitr.stop / pitr.discard  stop the copy / remove it and its volume.
import type { AgentOperation } from "@scalia/contracts";
import { DATABASE_SECRET_NAMES, databaseUnitOf, SECRETS_ROOT } from "@scalia/contracts";
import { Effect, FileSystem, type Schedule } from "effect";
import { CommandRunner } from "@/exec/command";
import { READY_SCHEDULE } from "@/exec/database";
import { configPathOf, POSTGRES_CAPABILITIES, pgbackrestIn } from "@/exec/postgres";
import { imageOfUnit, QUADLET_DIR, SUFFIX } from "@/exec/replicas";
import type { Refusal } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

type PitrOperation = Extract<AgentOperation, { readonly op: `pitr.${string}` }>;

export const isRestoreOperation = (op: AgentOperation): op is PitrOperation =>
  op.op.startsWith("pitr.");
type RestoreRefusal = Refusal<"executor">;

const refuse = (cause: string, fix: string): RestoreRefusal => fail("executor", cause, fix).error;

const copyOf = (instance: string): string => `scalia-restore-${instance}`;
const volumeLine = (volume: string): string => `Volume=${volume}:/var/lib/postgresql:idmap`;
const PG_DATA = "/var/lib/postgresql/18/docker";

const run = (args: ReadonlyArray<string>, what: string, fix: string) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const reply = yield* runner.run(args);
    if (reply.exitCode !== 0)
      return yield* Effect.fail(refuse(`${what} failed: ${reply.output.slice(-1000)}`, fix));
    return reply.output;
  });

// The source's unit text and the image it runs. A source that is not a database on this VM is refused before anything runs.
const sourceUnit = (source: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = `${QUADLET_DIR}/${databaseUnitOf(source)}${SUFFIX}`;
    const missing = refuse(
      `database ${source} has no unit on this VM (${path})`,
      "send the restore to the VM that runs the database",
    );
    if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false))))
      return yield* Effect.fail(missing);
    const text = yield* fs.readFileString(path).pipe(Effect.mapError(() => missing));
    const image = imageOfUnit(text);
    if (image === undefined)
      return yield* Effect.fail(
        refuse(`the unit of database ${source} names no single image`, "create the database again"),
      );
    return { path, text, image };
  });

// The flags every container of a restore shares: the trusted runtime and hardening of the database unit, the restored volume,
// and the source's secrets and pgBackRest config. No no-new-privileges: gosu hangs under AppArmor (restore-nnp-apparmor).
const containerFlags = (instance: string, source: string): string[] => [
  "--runtime=crun",
  "--userns=auto",
  "--cap-drop=ALL",
  ...POSTGRES_CAPABILITIES.map((cap) => `--cap-add=${cap}`),
  "-v",
  `${databaseUnitOf(instance)}:/var/lib/postgresql:idmap`,
  "-v",
  `${SECRETS_ROOT}/${databaseUnitOf(source)}:/run/secrets:ro,U`,
  "-v",
  `${configPathOf(source)}:/etc/pgbackrest/pgbackrest.conf:ro`,
];

const REPO_FIX =
  "check the storage connection and that a backup exists before the target, then start the restore again";

export const runRestoreOperation = (
  op: PitrOperation,
  ready: Schedule.Schedule<unknown> = READY_SCHEDULE,
): Effect.Effect<void, RestoreRefusal, CommandRunner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    switch (op.op) {
      case "pitr.restore": {
        const { image } = yield* sourceUnit(op.source);
        const fs = yield* FileSystem.FileSystem;
        for (const name of DATABASE_SECRET_NAMES)
          if (
            !(yield* fs
              .exists(`${SECRETS_ROOT}/${databaseUnitOf(op.source)}/${name}`)
              .pipe(Effect.orElseSucceed(() => false)))
          )
            return yield* Effect.fail(
              refuse(
                `the secrets of database ${op.source} are not on this VM (${name})`,
                "deliver the database's secrets again, then start the restore again",
              ),
            );
        const flags = containerFlags(op.instance, op.source);
        // pgBackRest restores into an empty directory owned by postgres; the new volume has none yet.
        yield* run(
          [
            "podman",
            "run",
            "--rm",
            ...flags,
            image,
            "install",
            "-d",
            "-o",
            "postgres",
            "-g",
            "postgres",
            "-m",
            "700",
            PG_DATA,
          ],
          "preparing the restored volume",
          "check the VM's podman and its disk space, then start the restore again",
        );
        yield* run(
          [
            "podman",
            "run",
            "--rm",
            ...flags,
            image,
            "gosu",
            "postgres",
            "pgbackrest",
            "--stanza=main",
            "--type=time",
            `--target=${op.pointInTime.replace("T", " ").replace("Z", "+00")}`,
            "--target-action=promote",
            "restore",
          ],
          "pgBackRest restore",
          REPO_FIX,
        );
        return;
      }
      case "pitr.start": {
        const { image } = yield* sourceUnit(op.source);
        // A copy left by an earlier attempt is replaced: the restored volume is the state, the container is not.
        yield* run(
          ["podman", "rm", "-f", "-t", "0", copyOf(op.instance)],
          "removing an earlier copy",
          REPO_FIX,
        );
        yield* run(
          [
            "podman",
            "run",
            "-d",
            "--name",
            copyOf(op.instance),
            ...containerFlags(op.instance, op.source),
            image,
            "postgres",
            "-c",
            "archive_mode=off",
          ],
          "starting the restored copy",
          "read `podman logs` of the copy, then start the restore again",
        );
        return;
      }
      case "pitr.check":
        // Passes only when the copy answers on its socket and is out of recovery: a promoted instance.
        yield* run(
          [
            "podman",
            "exec",
            copyOf(op.instance),
            "psql",
            "-U",
            "postgres",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-Atc",
            "select 1/(1 - pg_is_in_recovery()::int)",
          ],
          "checking the restored copy",
          "wait for the copy to finish its recovery, then check again",
        );
        return;
      case "pitr.stop":
        yield* run(["podman", "stop", copyOf(op.instance)], "stopping the restored copy", REPO_FIX);
        return;
      case "pitr.discard":
        yield* run(
          ["podman", "rm", "-f", "-t", "0", copyOf(op.instance)],
          "removing the restored copy",
          REPO_FIX,
        );
        yield* run(
          ["podman", "volume", "rm", "-f", databaseUnitOf(op.instance)],
          "removing the restored volume",
          "remove the volume by hand with podman volume rm",
        );
        return;
      case "pitr.switch": {
        const unit = yield* sourceUnit(op.source);
        const current = unit.text
          .split("\n")
          .find((line) => line.endsWith(":/var/lib/postgresql:idmap"));
        if (current === undefined)
          return yield* Effect.fail(
            refuse(
              `the unit of database ${op.source} has no data volume line`,
              "create the database again",
            ),
          );
        yield* run(
          ["podman", "rm", "-f", "-t", "10", copyOf(op.instance)],
          "stopping the restored copy",
          REPO_FIX,
        );
        const fs = yield* FileSystem.FileSystem;
        yield* fs
          .writeFileString(
            unit.path,
            unit.text.replace(current, volumeLine(databaseUnitOf(op.instance))),
          )
          .pipe(
            Effect.mapError(() =>
              refuse(
                `could not write ${unit.path}`,
                "check that agent-exec runs as root, then confirm the restore again",
              ),
            ),
          );
        const service = `${databaseUnitOf(op.source)}.service`;
        yield* run(["systemctl", "daemon-reload"], "systemctl daemon-reload", REPO_FIX);
        yield* run(
          ["systemctl", "restart", service],
          `restarting ${service}`,
          `read journalctl -u ${service}`,
        );
        yield* run(
          [
            "podman",
            "exec",
            databaseUnitOf(op.source),
            "pg_isready",
            "-h",
            "127.0.0.1",
            "-U",
            "postgres",
          ],
          `waiting for ${service} on the restored data`,
          `read journalctl -u ${service}; the database did not answer in time`,
        ).pipe(Effect.retry(ready));
        yield* run(
          pgbackrestIn(op.source, ["--type=full", "backup"]),
          "the full backup after the switch",
          REPO_FIX,
        );
        return;
      }
    }
  });
