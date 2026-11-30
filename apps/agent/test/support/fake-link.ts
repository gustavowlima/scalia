import type {
  AgentLogLine,
  AgentOperation,
  DatabaseBackupFacts,
  HostOs,
  ReplicaLogsQuery,
  ReplicaStats,
  ReplicaWire,
  VmPublicKeys,
} from "@scalia/contracts";
import { Effect } from "effect";
import {
  ExecLinkError,
  type ExecLinkService,
  ExecSocketUnreachable,
  type HostHardware,
} from "@/net/exec-link";

// A link that runs nothing (ADR-007): every call is recorded by name and answered from the values given. Operations and
// secrets.restore succeed unless `refuse` names them. A query with no value given fails, so a test sees a request it did
// not expect. Names: "replicas.list", "service.start web-1", "keys.provision", "identity.key", and so on.
// `unreachable` makes the first calls find the socket unreachable, as a socket that is not listening yet does: each of
// those attempts is recorded in `calls`, so a test can count the attempts a retry made.
export type FakeLinkAnswers = {
  readonly replicas?: ReadonlyArray<ReplicaWire>;
  readonly keys?: VmPublicKeys;
  readonly host?: { readonly os: HostOs; readonly hardware: HostHardware };
  readonly identityKey?: string;
  readonly refuse?: Readonly<Record<string, { readonly cause: string; readonly fix: string }>>;
  readonly unreachable?: number;
  // The answer to replica.logs: a script of the poll, so a test can make a read fail or return lines in turn.
  readonly logs?: (
    query: Omit<ReplicaLogsQuery, "op">,
  ) => Effect.Effect<ReadonlyArray<AgentLogLine>, ExecLinkError>;
  // The answer to replica.stats, by replica id. A replica not in the map is refused, as agent-exec refuses a missing cgroup.
  readonly stats?: Readonly<Record<string, ReplicaStats>>;
  // The answer to db.backupFacts. Absent, the query is refused, as agent-exec refuses when it cannot read at all.
  readonly backupFacts?: {
    readonly facts: ReadonlyArray<DatabaseBackupFacts>;
    readonly unreadable: ReadonlyArray<{ readonly databaseId: string; readonly cause: string }>;
  };
};

const operationName = (op: AgentOperation): string =>
  op.op === "service.start" || op.op === "service.stop" ? `${op.op} ${op.unit}` : op.op;

export const fakeLink = (answers: FakeLinkAnswers = {}) => {
  const calls: string[] = [];
  const operations: AgentOperation[] = [];
  let unreachableLeft = answers.unreachable ?? 0;
  const refusedBy = (name: string): ExecLinkError | undefined => {
    const refused = answers.refuse?.[name];
    return refused === undefined ? undefined : new ExecLinkError(refused);
  };
  // One attempt: it is recorded, then it either finds the socket unreachable or gets its answer.
  const attempt = <A>(
    name: string,
    answer: () => Effect.Effect<A, ExecLinkError>,
  ): Effect.Effect<A, ExecLinkError> =>
    Effect.suspend(() => {
      calls.push(name);
      if (unreachableLeft > 0) {
        unreachableLeft -= 1;
        return Effect.fail(
          new ExecSocketUnreachable({
            cause: `agent-exec at /test/agent-exec.sock did not carry ${name}: could not connect: ENOENT`,
            fix: "check that scalia-agent-exec.service is running and that SCALIA_EXEC_SOCKET is the path it serves",
          }),
        );
      }
      return answer();
    });
  const query = <A>(name: string, value: A | undefined): Effect.Effect<A, ExecLinkError> =>
    attempt(name, () => {
      const refused = refusedBy(name);
      if (refused !== undefined) return Effect.fail(refused);
      if (value === undefined)
        return Effect.fail(
          new ExecLinkError({
            cause: `${name} was not answered by the fake link`,
            fix: "give the fake link an answer for it",
          }),
        );
      return Effect.succeed(value);
    });
  const link: ExecLinkService = {
    operation: (op) =>
      attempt(operationName(op), () => {
        operations.push(op);
        const refused = refusedBy(operationName(op));
        return refused === undefined ? Effect.void : Effect.fail(refused);
      }),
    replicas: () => query("replicas.list", answers.replicas),
    secretsRestore: () =>
      attempt("secrets.restore", () => {
        const refused = refusedBy("secrets.restore");
        return refused === undefined ? Effect.void : Effect.fail(refused);
      }),
    hostProbe: () => query("host.probe", answers.host),
    keysProvision: () => query("keys.provision", answers.keys),
    identityKey: () => query("identity.key", answers.identityKey),
    registryCredentials: (host) =>
      attempt(`registry.credentials ${host}`, () => {
        const refused = refusedBy("registry.credentials");
        return refused === undefined ? Effect.void : Effect.fail(refused);
      }),
    backupFacts: () =>
      attempt("db.backupFacts", () =>
        answers.backupFacts === undefined
          ? Effect.fail(
              refusedBy("db.backupFacts") ??
                new ExecLinkError({
                  cause: "db.backupFacts was not answered by the fake link",
                  fix: "give the fake link a backupFacts answer",
                }),
            )
          : Effect.succeed(answers.backupFacts),
      ),
    replicaStats: (replicaId) =>
      attempt(`replica.stats ${replicaId}`, () => {
        const stats = answers.stats?.[replicaId];
        return stats === undefined
          ? Effect.fail(
              new ExecLinkError({
                cause: `replica.stats of ${replicaId} was not answered by the fake link`,
                fix: "give the fake link a stats answer for this replica",
              }),
            )
          : Effect.succeed(stats);
      }),
    replicaLogs: (q) =>
      attempt(`replica.logs ${q.replicaId}`, () =>
        answers.logs === undefined
          ? Effect.fail(
              new ExecLinkError({
                cause: "replica.logs was not answered by the fake link",
                fix: "give the fake link a logs answer",
              }),
            )
          : answers.logs(q),
      ),
  };
  return { link, calls, operations };
};
