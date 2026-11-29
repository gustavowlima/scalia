// The exec socket (T027): a real unix socket. One JSON line per request, one JSON line per answer; an operation outside the
// closed list is refused; a line over the frame limit is refused and the connection closed. The socket file is owned by
// root and the agent-net group, mode 0660: no one else can open it.
import { expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Fiber, Layer } from "effect";
import { MAX_LINE_BYTES } from "@/exec/agent-exec";
import { ExecLock } from "@/exec/exec-lock";
import { serveExecSocket } from "@/exec/exec-socket";
import { Redactor } from "@/exec/redact";
import { SecretsRestored } from "@/exec/secrets-restored";
import { fakeCommandRunner } from "./support/fake-host";
import { fakeVault } from "./support/fake-seal";

// Sends the chunks on one connection and collects the lines the server answers, up to `count` lines or the close.
const exchange = (path: string, chunks: ReadonlyArray<string>, count: number): Promise<string[]> =>
  new Promise((resolve, reject) => {
    const lines: string[] = [];
    let buffer = "";
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      resolve(lines);
    };
    // Bun writes part of a large payload and waits for `drain` before the rest goes out, so the queue is flushed there.
    const queue = chunks.map((chunk) => new TextEncoder().encode(chunk));
    const flush = (socket: { write: (bytes: Uint8Array) => number }) => {
      while (queue.length > 0) {
        const head = queue[0] ?? new Uint8Array();
        const written = socket.write(head);
        if (written < head.byteLength) {
          queue[0] = head.subarray(written);
          return;
        }
        queue.shift();
      }
    };
    Bun.connect({
      unix: path,
      socket: {
        open: flush,
        drain: flush,
        data(socket, data) {
          buffer += new TextDecoder().decode(data);
          const parts = buffer.split("\n");
          buffer = parts.pop() ?? "";
          for (const line of parts) if (line !== "") lines.push(line);
          if (lines.length >= count) {
            socket.end();
            done();
          }
        },
        close: done,
        error: (_socket, error) => reject(error),
      },
    }).catch(reject);
  });

const waitForFile = async (path: string) => {
  for (let attempt = 0; attempt < 200 && !existsSync(path); attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
};

test("the exec socket runs listed operations, refuses unknown ones, and bounds the frame size", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scalia-exec-"));
  const path = join(dir, "run", "agent-exec.sock");
  try {
    const layer = Layer.mergeAll(
      BunServices.layer,
      fakeCommandRunner(() => ({ exitCode: 0, output: "" })).layer,
      Redactor.layer,
      fakeVault().layer,
      ExecLock.layer,
      SecretsRestored.layer,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const server = yield* Effect.forkChild(
          serveExecSocket(path, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }),
        );
        yield* Effect.promise(() => waitForFile(path));
        const answers = yield* Effect.promise(() =>
          exchange(
            path,
            ['{"op":"service.start","unit":"web-1"}\n', '{"op":"exec","cmd":"id"}\n'],
            2,
          ),
        );
        expect(JSON.parse(answers[0] ?? "")).toEqual({ ok: true, op: "service.start" });
        expect(JSON.parse(answers[1] ?? "")).toMatchObject({
          ok: false,
          kind: "unknown-operation",
        });

        const oversized = yield* Effect.promise(() =>
          exchange(path, ["x".repeat(MAX_LINE_BYTES + 10)], 1),
        );
        expect(JSON.parse(oversized[0] ?? "")).toMatchObject({ ok: false, kind: "line-too-long" });

        // The socket file is 0660 (its group is the agent-net group) and its directory is traversable, 0755.
        expect(statSync(path).mode & 0o777).toBe(0o660);
        expect(statSync(join(dir, "run")).mode & 0o777).toBe(0o755);
        yield* Fiber.interrupt(server);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
    // Once the server stops, the socket file is gone.
    expect(existsSync(path)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
