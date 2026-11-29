// Writes the KEK file the panel reads at start (format and mode in packages/contracts/src/panel-init.ts). The file is created
// exclusively, so an install that already has a KEK keeps it: a second `scalia init` is refused before anything is written.
// It is then given to the panel's user, because the panel refuses a KEK file that another user owns (apps/api/src/crypto/kek.ts).
// A failure after the file was created removes it, so a rerun is not refused on a file this run left behind.
import { encodeKekFile, KEK_FILE_MODE, kekFileModeProblem } from "@scalia/contracts";
import { Effect, FileSystem, Option, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PlatError } from "@/client";

export type KekOwner = { readonly uid: number; readonly gid: number };

const refuse = (cause: string, fix: string) =>
  new PlatError({ message: "scalia init stopped", cause, fix });

// The mode of the directory that holds the KEK file, the one images/bootc/control/config/tmpfiles.d/scalia.conf gives it.
const KEK_DIR_MODE = 0o755;

// The uid and gid of the panel's user, read with `id` (an argv array, never a shell string). Refused before anything is
// written, so a user that does not exist stops the run at its start.
export const kekOwnerOf = Effect.fnUntraced(function* (
  user: string,
): Effect.fn.Return<KekOwner, PlatError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const idOf = (flag: "-u" | "-g") =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make("id", [flag, "--", user]));
        const [exitCode, stdout] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))],
          { concurrency: "unbounded" },
        );
        return { exitCode: Number(exitCode), id: Number(stdout.trim()) };
      }),
    ).pipe(
      Effect.mapError((error) =>
        refuse(
          `the user ${user} cannot be looked up: ${String(error)}`,
          "Check that the id command exists, then run scalia init again",
        ),
      ),
      Effect.flatMap(({ exitCode, id }) =>
        exitCode === 0 && Number.isInteger(id)
          ? Effect.succeed(id)
          : Effect.fail(
              refuse(
                `there is no user named ${user} on this host`,
                `Create the panel's user (the one the systemd unit runs as), or pass its name with --kek-owner`,
              ),
            ),
      ),
    );
  return { uid: yield* idOf("-u"), gid: yield* idOf("-g") };
});

export const writeKekFile = Effect.fnUntraced(function* (
  path: string,
  kek: Uint8Array,
  owner: KekOwner,
): Effect.fn.Return<void, PlatError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const ioFailure = (error: { readonly message: string }) =>
    refuse(
      `the KEK file at ${path} cannot be written: ${error.message}`,
      "Check that the directory exists and is writable by the user that runs scalia init, then run it again",
    );
  if (yield* fs.exists(path).pipe(Effect.mapError(ioFailure)))
    return yield* refuse(
      `a KEK file already exists at ${path}, so this host may already be initialized`,
      "If the panel database has an owner, keep this file: it holds the key of that install. If it has none, an earlier run stopped before it finished: remove this file, then run scalia init again",
    );
  // The directory is the panel user's to traverse (tmpfiles.d gives /etc/scalia 0755 root root). A directory that exists
  // with another mode is refused, not changed; one this run creates is set to 0755 explicitly, because the umask could
  // remove the traverse bit that the mode asked for.
  const directory = pathService.dirname(path);
  if (yield* fs.exists(directory).pipe(Effect.mapError(ioFailure))) {
    // lstat, not stat: a symlink must not be followed to some other directory. The owner must be root or this run's user,
    // so no other account can unlink or replace the KEK file inside it.
    const info = yield* fs.lstat(directory).pipe(Effect.mapError(ioFailure));
    if (info.type !== "Directory")
      return yield* refuse(
        `${directory} for the KEK file is not a directory (it is a symlink or a file)`,
        `Replace it with a real directory with mode ${KEK_DIR_MODE.toString(8)} owned by root, then run scalia init again`,
      );
    // The file API reports the owner as an Option: an unknown owner is refused, never assumed to be root.
    const owner = Option.getOrUndefined(info.uid);
    const runner = process.getuid?.();
    if (owner === undefined || (owner !== 0 && owner !== runner))
      return yield* refuse(
        `the directory ${directory} for the KEK file is owned by another user, so that user could replace the file`,
        `Make root own it: chown root ${directory}, then run scalia init again`,
      );
    const mode = info.mode & 0o777;
    if (mode !== KEK_DIR_MODE)
      return yield* refuse(
        `the directory ${directory} for the KEK file has mode ${mode.toString(8)}, not ${KEK_DIR_MODE.toString(8)}, so the panel's user cannot read the file in it`,
        `Run chmod ${KEK_DIR_MODE.toString(8)} ${directory}, then run scalia init again`,
      );
  } else {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: KEK_DIR_MODE })
      .pipe(Effect.mapError(ioFailure));
    // Check the type again before chmod, which follows links: a symlink put in place after mkdir must not be chmod'ed.
    const made = yield* fs.lstat(directory).pipe(Effect.mapError(ioFailure));
    if (made.type !== "Directory")
      return yield* refuse(
        `${directory} became something other than a directory while the KEK file was being prepared`,
        "Remove it and run scalia init again",
      );
    yield* fs.chmod(directory, KEK_DIR_MODE).pipe(Effect.mapError(ioFailure));
  }
  yield* fs
    .writeFileString(path, encodeKekFile(kek), { flag: "wx", mode: KEK_FILE_MODE })
    .pipe(Effect.mapError(ioFailure));
  // From here the file is this run's: any refusal removes it, so the rerun starts clean.
  yield* Effect.gen(function* () {
    yield* fs
      .chown(path, owner.uid, owner.gid)
      .pipe(
        Effect.mapError((error) =>
          refuse(
            `the KEK file at ${path} cannot be given to the panel's user: ${error.message}`,
            "Run scalia init as root, so that it can give the file to the panel's user, then run it again",
          ),
        ),
      );
    // The umask can only remove bits, so a group or other bit here means the file was not created as asked. The owner
    // check confirms the chown took effect. Both are read back from the file, not from the request.
    const info = yield* fs.lstat(path).pipe(Effect.mapError(ioFailure));
    const problem = kekFileModeProblem(info.mode);
    if (problem !== undefined)
      return yield* refuse(
        problem,
        `Run chmod 0400 ${path}, then check the umask of the user that runs scalia init`,
      );
    const uid = Option.getOrUndefined(info.uid);
    if (uid !== owner.uid)
      return yield* refuse(
        `the KEK file is owned by uid ${uid ?? "unknown"}, not by the panel's uid ${owner.uid}`,
        `Run chown <panel user> ${path} as root, then run scalia init again`,
      );
  }).pipe(Effect.onError(() => fs.remove(path).pipe(Effect.ignore)));
});
