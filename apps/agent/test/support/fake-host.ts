import { ByteSize, Effect, FileSystem, Layer, Path, PlatformError } from "effect";
import { type CommandResult, CommandRunner } from "@/exec/command";
import { ExecLock } from "@/exec/exec-lock";
import { Redactor } from "@/exec/redact";
import { SecretsRestored } from "@/exec/secrets-restored";
import { fakeVault } from "./fake-seal";

// A command's answer. `output` is the merged text run returns. `stdout` and `stderr`, when given, are the two streams apart
// (what runStreams returns); when not, the whole output is stdout and stderr is empty.
export type FakeReply = CommandResult & {
  readonly stdout?: string;
  readonly stderr?: string;
};
export type CommandAnswer = (args: ReadonlyArray<string>) => FakeReply | Effect.Effect<FakeReply>;

// What `findmnt -n -o SOURCE --mountpoint <dir>` answers: the device the directory is mounted from, or exit 1 when the
// directory is not a mount point (findmnt's answer for "not found"). Every other command gets `otherwise`. A test passes a
// source that is not the state volume to check that the volume is refused.
export const mountAnswer =
  (source: string | undefined, otherwise: CommandAnswer): CommandAnswer =>
  (args) => {
    if (args[0] !== "findmnt") return otherwise(args);
    return source === undefined ? { exitCode: 1, output: "" } : { exitCode: 0, output: source };
  };

// A command runner that runs nothing: it records each argv (and the stdin it was given) and answers with `answer`. An
// answer may be an effect, so a test can hold a command open (a gate) while another request runs.
// `timeline`, when given, also gets one entry per command ("run <argv>"), so a test can check the order of steps.
export const fakeCommandRunner = (
  answer: CommandAnswer = () => ({
    exitCode: 0,
    output: "",
  }),
  timeline?: Array<string>,
) => {
  const calls: Array<ReadonlyArray<string>> = [];
  const inputs: Array<string | undefined> = [];
  const reply = (args: ReadonlyArray<string>, input: string | undefined) =>
    Effect.suspend(() => {
      calls.push([...args]);
      inputs.push(input);
      timeline?.push(`run ${args.join(" ")}`);
      const answered = answer(args);
      // isEffect narrows to an unknown effect; the answer's own type says it is an effect of a FakeReply.
      return Effect.isEffect(answered)
        ? (answered as Effect.Effect<FakeReply>)
        : Effect.succeed(answered);
    });
  const layer = Layer.succeed(CommandRunner, {
    run: (args, input) =>
      reply(args, input).pipe(Effect.map(({ exitCode, output }) => ({ exitCode, output }))),
    runStreams: (args, input) =>
      reply(args, input).pipe(
        Effect.map(({ exitCode, output, stdout, stderr }) => ({
          exitCode,
          stdout: stdout ?? output,
          stderr: stderr ?? "",
        })),
      ),
  });
  return { layer, calls, inputs };
};

// The I/O error a file that cannot be read or checked gives.
const ioError = (method: string, path: string) =>
  PlatformError.badArgument({
    module: "FileSystem",
    method,
    description: `${path} cannot be read`,
  });

// A fake host for the operations: it records each argv (and the stdin it was given) and each file it would write, and
// runs nothing. The answer decides each command's result, so a test can make one command fail. `readable` maps the
// paths that exist to their contents; any other path does not exist. `vault` seeds the sealed copies. `directories` maps a
// directory to the names in it; a directory not given is empty. `unreadable` lists the paths that fail to check and to read
// (an I/O error, not an absent file). `timeline` holds the commands run, the files overwritten and the paths removed, in order.
export const fakeHost = (
  answer: CommandAnswer = () => ({
    exitCode: 0,
    output: "",
  }),
  readable: Readonly<Record<string, string>> = {},
  vault: Readonly<Record<string, string>> = {},
  directories: Readonly<Record<string, ReadonlyArray<string>>> = {},
  unreadable: ReadonlyArray<string> = [],
  unwritable: ReadonlyArray<string> = [],
) => {
  const timeline: Array<string> = [];
  const runner = fakeCommandRunner(answer, timeline);
  const calls = runner.calls;
  const inputs = runner.inputs;
  const files: Array<[string, string]> = [];
  const modes = new Map<string, number>();
  // Files that exist on the fake host: written and not removed since. A write to a present file keeps its mode.
  const present = new Set<string>();
  // The mode each file had right after each write: what the file was readable as when its contents landed.
  const writtenModes: Array<[string, number | undefined]> = [];
  const removed: string[] = [];
  // Each directory made, with the mode it was asked for (a test checks a staging directory is 0700).
  const made: Array<[string, number | undefined]> = [];
  // Each chown made, with the uid and gid given (a test checks a pair is given to group caddy).
  const owners: Array<[string, number, number]> = [];
  const renamed: Array<[string, string]> = [];
  // The data each writeFile put over a file (the key scrub of disk.wipe writes zeros of the file's length in place).
  const overwritten: Array<[string, Uint8Array]> = [];
  const sealed = fakeVault(vault);
  const layer = Layer.mergeAll(
    runner.layer,
    ExecLock.layer,
    SecretsRestored.layer,
    Redactor.layer,
    sealed.layer,
    Path.layer,
    FileSystem.layerNoop({
      writeFileString: (path, contents, options) =>
        unwritable.includes(path)
          ? Effect.fail(ioError("writeFileString", path))
          : Effect.sync(() => {
              timeline.push(`write-text ${path}`);
              files.push([path, contents]);
              // Like the real write: the mode applies only when the file is created, so a present file keeps its mode.
              const effective = present.has(path) ? modes.get(path) : options?.mode;
              if (effective !== undefined) modes.set(path, effective);
              present.add(path);
              writtenModes.push([path, effective]);
            }),
      readFileString: (path) =>
        unreadable.includes(path)
          ? Effect.fail(ioError("readFileString", path))
          : Effect.succeed(readable[path] ?? ""),
      // A directory in `directories` exists, as the real one does, even when it holds no file.
      exists: (path) =>
        unreadable.includes(path)
          ? Effect.fail(ioError("exists", path))
          : Effect.succeed(Object.hasOwn(readable, path) || Object.hasOwn(directories, path)),
      // Only the size is modelled: the operations under test read nothing else from File.Info. The size is the length of
      // the path's contents in the readable map, so a test sets the length of the file it checks.
      stat: (path) =>
        Effect.succeed({
          size: ByteSize.bytes(new TextEncoder().encode(readable[path] ?? "").byteLength),
        } as FileSystem.File.Info),
      writeFile: (path, data) =>
        Effect.sync(() => {
          overwritten.push([path, data]);
          timeline.push(`write ${path}`);
        }),
      chmod: (path, mode) =>
        Effect.sync(() => {
          modes.set(path, mode);
        }),
      chown: (path, uid, gid) =>
        Effect.sync(() => {
          owners.push([path, uid, gid]);
        }),
      makeDirectory: (path, options) =>
        Effect.sync(() => {
          made.push([path, options?.mode]);
        }),
      readDirectory: (path) => Effect.succeed([...(directories[path] ?? [])]),
      rename: (from, to) =>
        Effect.sync(() => {
          renamed.push([from, to]);
        }),
      remove: (path) =>
        Effect.sync(() => {
          removed.push(path);
          timeline.push(`remove ${path}`);
          present.delete(path);
        }),
    }),
  );
  return {
    layer,
    calls,
    inputs,
    files,
    modes,
    present,
    writtenModes,
    removed,
    made,
    owners,
    renamed,
    overwritten,
    timeline,
    vault: sealed.values,
  };
};
