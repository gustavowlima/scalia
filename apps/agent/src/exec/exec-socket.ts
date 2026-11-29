// The exec socket (T027, ADR-007): agent-net sends one JSON request per line to a unix socket, and agent-exec answers
// each with one JSON line through handleLine. The socket is served by the platform's socket server (BunSocketServer, the
// only Bun-native piece, provided here). Who may connect: the directory is traversable but not writable by anyone but
// root, and the socket file is owned by root with group scalia-agent and mode 0660. Only root and the members of that
// group, which is the agent-net user alone, can open it. agent-exec does not read a peer credential: the file permission
// is the check, and the socket is never reachable from the network.

import { BunSocketServer } from "@effect/platform-bun";
import { Effect, FileSystem, Path } from "effect";
import * as Socket from "effect/socket/Socket";
import * as SocketServer from "effect/socket/SocketServer";
import { type HostServices, handleLine, redactRefusal, splitFrames } from "@/exec/agent-exec";

// One connection: read lines, answer each with one JSON line, in order. A malformed frame gets a refusal and the
// connection is closed, so a client that sends unbounded data cannot keep it open.
const serveConnection = (socket: Socket.Socket): Effect.Effect<void, never, HostServices> =>
  Effect.scoped(
    Effect.gen(function* () {
      // Bytes in, so the decoder sees Uint8Array chunks only.
      const pull = yield* Socket.readerBytes(socket);
      const writer = yield* socket.writer;
      const decoder = new TextDecoder();
      let buffer = "";
      yield* Effect.forever(
        Effect.gen(function* () {
          const chunks = yield* pull;
          for (const chunk of chunks) buffer += decoder.decode(chunk, { stream: true });
          const framed = splitFrames(buffer);
          if (!framed.ok) {
            const refusal = yield* redactRefusal(framed.error);
            yield* writer.write(`${JSON.stringify({ ok: false, ...refusal })}\n`);
            return yield* Effect.fail("close" as const);
          }
          buffer = framed.value.rest;
          for (const line of framed.value.lines) {
            if (line.trim() === "") continue;
            const reply = yield* handleLine(line);
            yield* writer.write(`${reply}\n`);
          }
        }),
      ).pipe(Effect.catch(() => Effect.void));
    }).pipe(Effect.catch(() => Effect.void)),
  );

// The owner the socket is handed to: root (uid 0) and the agent-net group (gid), in production. A test passes its own.
export type SocketOwner = { readonly uid: number; readonly gid: number };

// Serves the exec socket at `path` until the scope closes. A stale socket file is removed first. The directory is
// made traversable (0755, root-owned), and the socket is handed to `owner` with mode 0660 once it listens.
export const serveExecSocket = (
  path: string,
  owner: SocketOwner,
): Effect.Effect<never, unknown, HostServices | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pathOf = yield* Path.Path;
    yield* fs.makeDirectory(pathOf.dirname(path), { recursive: true, mode: 0o755 });
    yield* fs.remove(path, { force: true });
    return yield* Effect.gen(function* () {
      const server = yield* SocketServer.SocketServer;
      yield* fs.chown(path, owner.uid, owner.gid);
      yield* fs.chmod(path, 0o660);
      return yield* server.run(serveConnection);
    }).pipe(Effect.provide(BunSocketServer.layer({ path })));
  }).pipe(Effect.scoped);
