// The panel's key encryption key (ADR-019). It is loaded once at start from the file `scalia init` wrote (format and
// permissions in packages/contracts/src/panel-init.ts). The layer fails when the file is missing, readable by other users,
// or malformed, so a panel without a usable KEK never starts. TPM sealing (systemd-creds) is a future option, not read here.
import { decodeKekFile, kekFileModeProblem } from "@scalia/contracts";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";
import type { KeyBytes } from "@/crypto/envelope";

export class KekUnavailable extends Schema.TaggedError<KekUnavailable>()("KekUnavailable", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

const MISSING_FIX =
  "Run scalia init on this host, which writes the KEK file, or set SCALIA_KEK_FILE to the path of the file it wrote";

// The owner check. The file must belong to the uid the panel runs as: another owner can replace or read a file whatever
// its mode says. An owner that cannot be read, or a runtime without uids, refuses: no owner can then be proven.
export const kekOwnerProblem = (
  fileUid: number | undefined,
  processUid: number | undefined,
): string | undefined => {
  if (processUid === undefined)
    return "this runtime has no user id, so the KEK file's owner cannot be checked";
  if (fileUid === undefined) return "the KEK file's owner cannot be read";
  if (fileUid !== processUid)
    return `the KEK file is owned by uid ${fileUid}, but the panel runs as uid ${processUid}`;
  return undefined;
};

// Reads and checks the file. lstat, not stat: a symbolic link is refused, never followed to a file another user may own.
// The panel's directory (/etc/scalia) is root-owned, so the panel cannot swap the file between this check and the read.
// The fs calls are the only effects; decoding and the mode and owner checks are pure.
export const loadKekFile = Effect.fnUntraced(function* (
  path: string,
): Effect.fn.Return<KeyBytes, KekUnavailable, FileSystem> {
  const fs = yield* FileSystem;
  // The system error text stays out of the cause; the server log keeps it. The path is not secret, so the cause names it.
  const info = yield* fs.lstat(path).pipe(
    Effect.tapError((error) => Effect.logError(`cannot read the KEK file at ${path}`, error)),
    Effect.mapError(
      () =>
        new KekUnavailable({
          cause: `cannot read the KEK file at ${path}`,
          fix: MISSING_FIX,
        }),
    ),
  );
  if (info.type === "SymbolicLink")
    return yield* new KekUnavailable({
      cause: `${path} is a symbolic link`,
      fix: "Point SCALIA_KEK_FILE at the KEK file itself, not at a link to it",
    });
  if (info.type !== "File")
    return yield* new KekUnavailable({
      cause: `${path} is not a regular file`,
      fix: "Point SCALIA_KEK_FILE at the file scalia init wrote",
    });
  const modeProblem = kekFileModeProblem(info.mode);
  if (modeProblem !== undefined)
    return yield* new KekUnavailable({
      cause: modeProblem,
      fix: `Run chmod 0400 ${path} as the user that runs the panel, then start the panel again`,
    });
  const ownerProblem = kekOwnerProblem(Option.getOrUndefined(info.uid), process.getuid?.());
  if (ownerProblem !== undefined)
    return yield* new KekUnavailable({
      cause: ownerProblem,
      fix: `Run chown <panel user> ${path} as root, where <panel user> is the user that runs the panel, then start the panel again`,
    });
  const text = yield* fs.readFileString(path).pipe(
    Effect.tapError((error) => Effect.logError(`cannot read the KEK file at ${path}`, error)),
    Effect.mapError(
      () =>
        new KekUnavailable({
          cause: `cannot read the KEK file at ${path}`,
          fix: MISSING_FIX,
        }),
    ),
  );
  const decoded = decodeKekFile(text);
  if (!decoded.ok) return yield* new KekUnavailable({ cause: decoded.cause, fix: decoded.fix });
  return decoded.key;
});

export class KeyEncryptionKey extends Context.Service<
  KeyEncryptionKey,
  { readonly key: KeyBytes }
>()("api/crypto/KeyEncryptionKey") {
  // The KEK read from the file at `path`. Building the layer is the startup check.
  static readonly fromFile = (path: string) =>
    Layer.effect(
      KeyEncryptionKey,
      Effect.map(loadKekFile(path), (key) => KeyEncryptionKey.of({ key })),
    );
}
