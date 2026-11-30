// The agent-net side of the exec socket (ADR-007). agent-net never runs a privileged command: every operation and every
// local query goes to agent-exec as one JSON line, and the one reply line is decoded with the contract's schema. Each
// call opens its own connection, so a failed call leaves nothing half-open. The socket's path and mode are set by
// agent-exec, which serves exec/exec-socket.ts: root-owned, group scalia-agent, mode 0660. Only root and the agent-net user can open it.

import { BunSocket } from "@effect/platform-bun";
import {
  type AgentLogLine,
  type AgentOperation,
  type Capabilities,
  type DatabaseBackupFacts,
  type ExecRefused,
  ExecReply as ExecReplySchema,
  type ExecRequest,
  type ExecSuccess,
  type HostFacts,
  type HostOs,
  type ReplicaLogsQuery,
  type ReplicaStats,
  type ReplicaWire,
  type VmPublicKeys,
} from "@scalia/contracts";
import { Data, Duration, Effect, Schedule, Schema } from "effect";
import type * as Arr from "effect/Array";
import * as Socket from "effect/socket/Socket";
import { message } from "@/reconcile/types";

// A refusal of agent-exec, or a failure to reach it, with the cause and the fix. agent-exec has already redacted both.
export class ExecLinkError extends Data.TaggedError("ExecLinkError")<{
  readonly cause: string;
  readonly fix: string;
}> {}

// The socket did not carry the request: it is missing, refuses the connection, or closes before the reply. This is the only
// failure retryingLink retries; a refusal agent-exec sends on purpose stays a plain ExecLinkError and is never retried.
// A request that was written may have run before the socket closed. Every operation agent-net sends is safe to run twice:
// systemctl start and stop are idempotent, secrets.restore re-opens the sealed copy, keys.provision opens the existing pair.
export class ExecSocketUnreachable extends ExecLinkError {}

// agent-exec is Type=simple, so systemd starts agent-net as soon as agent-exec forks, not when its socket listens. A call
// that finds the socket unreachable retries every 500 ms, for at most two minutes from its first failure.
export const EXEC_SOCKET_RETRY = Schedule.spaced("500 millis").pipe(
  Schedule.upTo({ duration: "2 minutes" }),
);

// A point-in-time restore runs for minutes, so the timeout is long. It only stops a hung socket, not a slow operation.
export const CALL_TIMEOUT = Duration.minutes(30);
// The largest reply agent-net accepts: a replica list is a few hundred bytes, so this bounds a broken peer.
export const MAX_REPLY_BYTES = 1024 * 1024;

// Every failure of the socket itself names the path, what did not arrive, and the fix.
const unreachable = (socketPath: string, op: string, detail: string): ExecSocketUnreachable =>
  new ExecSocketUnreachable({
    cause: `agent-exec at ${socketPath} did not carry ${op}: ${detail}`,
    fix: "check that scalia-agent-exec.service is running and that SCALIA_EXEC_SOCKET is the path it serves",
  });

// The typed calls agent-net makes. Each returns the reply of its own operation, or fails with the refusal.
export type ExecLinkService = {
  readonly operation: (op: AgentOperation) => Effect.Effect<void, ExecLinkError>;
  readonly replicas: () => Effect.Effect<ReadonlyArray<ReplicaWire>, ExecLinkError>;
  readonly secretsRestore: () => Effect.Effect<void, ExecLinkError>;
  readonly hostProbe: () => Effect.Effect<
    { readonly os: HostOs; readonly hardware: HostHardware; readonly facts?: HostFacts },
    ExecLinkError
  >;
  readonly keysProvision: () => Effect.Effect<VmPublicKeys, ExecLinkError>;
  readonly identityKey: () => Effect.Effect<string, ExecLinkError>;
  // spec registry-pull: agent-exec writes Podman's client credentials for the registry host from this certificate.
  readonly registryCredentials: (
    host: string,
    certificatePem: string,
  ) => Effect.Effect<void, ExecLinkError>;
  // The replica's newest lines (agent-exec runs podman logs). A poll, not a stream: one request, one reply.
  readonly replicaLogs: (
    query: Omit<ReplicaLogsQuery, "op">,
  ) => Effect.Effect<ReadonlyArray<AgentLogLine>, ExecLinkError>;
  // The replica's resource counters (agent-exec reads its cgroup and systemd's restart count).
  readonly replicaStats: (replicaId: string) => Effect.Effect<ReplicaStats, ExecLinkError>;
  // The backup facts of every managed database on this VM (spec 005-database-backup-reliability): the ones agent-exec could read, and
  // the cause for each it could not.
  readonly backupFacts: () => Effect.Effect<
    {
      readonly facts: ReadonlyArray<DatabaseBackupFacts>;
      readonly unreadable: ReadonlyArray<{ readonly databaseId: string; readonly cause: string }>;
    },
    ExecLinkError
  >;
};

export type HostHardware = typeof Capabilities.Type;

const refused = (reply: ExecRefused): ExecLinkError =>
  new ExecLinkError({ cause: reply.cause, fix: reply.fix });

// Reads one reply line from the connection. The line ends at the first newline; a peer that closes first is an error.
// `pull` is taken before the request is written, so no byte of the reply is missed.
const readLine = (
  socketPath: string,
  op: string,
  pull: Effect.Effect<Arr.NonEmptyReadonlyArray<Uint8Array>, Socket.SocketError>,
): Effect.Effect<string, ExecLinkError> =>
  Effect.gen(function* () {
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const chunks = yield* pull;
      for (const chunk of chunks) buffer += decoder.decode(chunk, { stream: true });
      const end = buffer.indexOf("\n");
      if (end !== -1) return buffer.slice(0, end);
      if (buffer.length > MAX_REPLY_BYTES)
        return yield* Effect.fail(
          new ExecLinkError({
            cause: `agent-exec replied with more than ${MAX_REPLY_BYTES} bytes without a newline`,
            fix: "report this as an agent bug; agent-exec answers each request with one line",
          }),
        );
    }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ExecLinkError
        ? error
        : unreachable(socketPath, op, `the socket closed before it answered: ${message(error)}`),
    ),
  );

// One request, one reply. The reply is decoded with the contract's schema; a refusal becomes the error.
const call = (
  socketPath: string,
  request: ExecRequest,
): Effect.Effect<ExecSuccess, ExecLinkError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* Socket.Socket;
      const pull = yield* Socket.readerBytes(socket);
      const writer = yield* socket.writer;
      yield* writer
        .write(`${JSON.stringify(request)}\n`)
        .pipe(
          Effect.mapError((error) =>
            unreachable(socketPath, request.op, `could not send: ${message(error)}`),
          ),
        );
      return yield* readLine(socketPath, request.op, pull);
    }).pipe(
      Effect.provide(BunSocket.layerNet({ path: socketPath })),
      // A failure to connect is a socket error; the calls above already fail with an ExecLinkError.
      Effect.mapError((error) =>
        error instanceof ExecLinkError
          ? error
          : unreachable(socketPath, request.op, `could not connect: ${message(error)}`),
      ),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: CALL_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new ExecLinkError({
            cause: `agent-exec did not answer ${request.op} within ${Duration.toMinutes(CALL_TIMEOUT)} minutes`,
            fix: "check the journal of scalia-agent-exec.service for the operation that hangs",
          }),
        ),
    }),
    Effect.flatMap((line) =>
      Effect.try({
        try: () => Schema.decodeUnknownSync(ExecReplySchema)(JSON.parse(line)),
        catch: (error) =>
          new ExecLinkError({
            cause: `agent-exec sent a reply agent-net does not understand: ${message(error)}`,
            fix: "agent-net and agent-exec must come from the same build; rebuild the image",
          }),
      }),
    ),
    Effect.flatMap((reply) => (reply.ok ? Effect.succeed(reply) : Effect.fail(refused(reply)))),
  );

// A reply of another operation than the one asked for is an error: the call's typed result would be a lie.
const unexpected = (asked: string, reply: ExecSuccess): ExecLinkError =>
  new ExecLinkError({
    cause: `agent-exec answered ${reply.op} to ${asked}`,
    fix: "agent-net and agent-exec must come from the same build; rebuild the image",
  });

// The live link: the socket at `socketPath`. The reconciler, the boot step and the registration each take one of these.
export const makeExecLink = (socketPath: string): ExecLinkService => ({
  operation: (op) =>
    call(socketPath, op).pipe(
      Effect.flatMap((reply) =>
        reply.op === op.op ? Effect.void : Effect.fail(unexpected(op.op, reply)),
      ),
    ),
  replicas: () =>
    call(socketPath, { op: "replicas.list" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "replicas.list"
          ? Effect.succeed(reply.replicas)
          : Effect.fail(unexpected("replicas.list", reply)),
      ),
    ),
  secretsRestore: () =>
    call(socketPath, { op: "secrets.restore" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "secrets.restore"
          ? Effect.void
          : Effect.fail(unexpected("secrets.restore", reply)),
      ),
    ),
  hostProbe: () =>
    call(socketPath, { op: "host.probe" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "host.probe"
          ? Effect.succeed({
              os: reply.os,
              hardware: reply.hardware,
              ...(reply.facts === undefined ? {} : { facts: reply.facts }),
            })
          : Effect.fail(unexpected("host.probe", reply)),
      ),
    ),
  keysProvision: () =>
    call(socketPath, { op: "keys.provision" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "keys.provision"
          ? Effect.succeed(reply.keys)
          : Effect.fail(unexpected("keys.provision", reply)),
      ),
    ),
  identityKey: () =>
    call(socketPath, { op: "identity.key" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "identity.key"
          ? Effect.succeed(reply.pkcs8)
          : Effect.fail(unexpected("identity.key", reply)),
      ),
    ),
  registryCredentials: (host, certificatePem) =>
    call(socketPath, { op: "registry.credentials", host, certificatePem }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "registry.credentials"
          ? Effect.void
          : Effect.fail(unexpected("registry.credentials", reply)),
      ),
    ),
  replicaLogs: (query) =>
    call(socketPath, { ...query, op: "replica.logs" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "replica.logs"
          ? Effect.succeed(reply.lines)
          : Effect.fail(unexpected("replica.logs", reply)),
      ),
    ),
  backupFacts: () =>
    call(socketPath, { op: "db.backupFacts" }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "db.backupFacts"
          ? Effect.succeed({ facts: reply.facts, unreadable: reply.unreadable })
          : Effect.fail(unexpected("db.backupFacts", reply)),
      ),
    ),
  replicaStats: (replicaId) =>
    call(socketPath, { op: "replica.stats", replicaId }).pipe(
      Effect.flatMap((reply) =>
        reply.op === "replica.stats"
          ? Effect.succeed(reply.stats)
          : Effect.fail(unexpected("replica.stats", reply)),
      ),
    ),
});

// The retry policy over any link: a call that finds the socket unreachable is run again on `retry`, each call with its own
// schedule run. A refusal passes at once, so an operation runs once per refusal. One wrapper over the whole service, not one
// per call: the rule about what retries lives here.
export const retryingLink = (
  link: ExecLinkService,
  retry: typeof EXEC_SOCKET_RETRY = EXEC_SOCKET_RETRY,
): ExecLinkService => {
  const retried = <A>(program: Effect.Effect<A, ExecLinkError>) =>
    program.pipe(
      Effect.retry({ schedule: retry, while: (error) => error instanceof ExecSocketUnreachable }),
    );
  return {
    operation: (op) => retried(link.operation(op)),
    replicas: () => retried(link.replicas()),
    secretsRestore: () => retried(link.secretsRestore()),
    hostProbe: () => retried(link.hostProbe()),
    keysProvision: () => retried(link.keysProvision()),
    identityKey: () => retried(link.identityKey()),
    registryCredentials: (host, certificatePem) =>
      retried(link.registryCredentials(host, certificatePem)),
    replicaLogs: (query) => retried(link.replicaLogs(query)),
    replicaStats: (replicaId) => retried(link.replicaStats(replicaId)),
    backupFacts: () => retried(link.backupFacts()),
  };
};
