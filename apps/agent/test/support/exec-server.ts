import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Fiber, Layer } from "effect";
import type { CommandResult } from "@/exec/command";
import { ExecLock } from "@/exec/exec-lock";
import { serveExecSocket } from "@/exec/exec-socket";
import { Redactor } from "@/exec/redact";
import { SecretsRestored } from "@/exec/secrets-restored";
import { type ExecLinkService, makeExecLink } from "@/net/exec-link";
import { fakeCommandRunner } from "./fake-host";
import { fakeVault } from "./fake-seal";

// Runs agent-exec's real socket server (exec/exec-socket.ts) on a unix socket, with a fake command runner and a fake vault,
// and gives the callback agent-net's real link to it. The server stops when the callback returns. `calls` is every argv the
// exec side ran, so a test can see what agent-net asked for. The directory is under /tmp: unix socket paths are short.
export const withExecServer = async <A>(
  options: {
    readonly answer?: (args: ReadonlyArray<string>) => CommandResult;
    readonly vault?: Readonly<Record<string, string>>;
  },
  use: (context: {
    readonly link: ExecLinkService;
    readonly calls: ReadonlyArray<ReadonlyArray<string>>;
    readonly socketPath: string;
  }) => Promise<A>,
): Promise<A> => {
  const dir = await mkdtemp(join("/tmp", "scalia-exec-"));
  const socketPath = join(dir, "agent-exec.sock");
  const runner = fakeCommandRunner(options.answer);
  const layer = Layer.mergeAll(
    BunServices.layer,
    runner.layer,
    ExecLock.layer,
    SecretsRestored.layer,
    Redactor.layer,
    fakeVault(options.vault ?? {}).layer,
  );
  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* Effect.forkChild(
            serveExecSocket(socketPath, {
              uid: process.getuid?.() ?? 0,
              gid: process.getgid?.() ?? 0,
            }),
          );
          for (let attempt = 0; attempt < 200 && !existsSync(socketPath); attempt += 1)
            yield* Effect.sleep("10 millis");
          const value = yield* Effect.promise(() =>
            use({ link: makeExecLink(socketPath), calls: runner.calls, socketPath }),
          );
          yield* Fiber.interrupt(server);
          return value;
        }).pipe(Effect.provide(layer)),
      ),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
