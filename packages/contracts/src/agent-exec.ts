import { Schema } from "effect";
import {
  AgentLogLine,
  Capabilities,
  DatabaseBackupFacts,
  DeliveryPublicKey,
  HostOs,
  ReplicaWire,
  WireguardPublicKey,
} from "./agent";
import { AgentOperation, OPERATION_NAMES } from "./agent-operations";

// The socket between the two agent processes (ADR-007). agent-net writes one JSON request per line to the exec socket
// and reads one JSON reply per line. A request is either one of the panel's operations (AgentOperation, the shapes the
// sync stream carries) or one of the local queries below. The query list is closed, and the panel cannot send one: the
// sync stream decodes AgentOperation only, so a query is reachable from agent-net alone.
export const EXEC_SOCKET_PATH = "/run/scalia/agent-exec.sock" as const;

// The local queries: each runs something agent-net has no privilege to run (systemctl, the sealed vault, the host
// commands, the keys). They answer with data, never with a command.
export const QUERY_NAMES = [
  "replicas.list",
  "secrets.restore",
  "host.probe",
  "keys.provision",
  "identity.key",
  "replica.logs",
  "replica.stats",
  "registry.credentials",
  "db.backupFacts",
] as const;

const Query = <Op extends string>(op: Op) => Schema.Struct({ op: Schema.Literal(op) });
// The newest lines of one replica's container (ADR-034): `podman logs` of it, from the cursor on (`since`, the time podman
// printed on the last line the caller holds), at most `limit` lines. agent-net polls it: this socket answers one request
// with one reply, so there is no stream. The cursor is checked to be a time, so no option text reaches podman.
export const ReplicaLogsQuery = Schema.Struct({
  op: Schema.Literal("replica.logs"),
  replicaId: ReplicaWire.fields.id,
  since: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9TZ:.+-]{1,64}$/))),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
});
export type ReplicaLogsQuery = typeof ReplicaLogsQuery.Type;

// The resource counters of one replica (ADR-034, T079): its cgroup's CPU time, memory and I/O bytes, and how many times systemd
// restarted its unit. Counters, not rates: the panel's metrics store turns them into rates.
export const ReplicaStatsQuery = Schema.Struct({
  op: Schema.Literal("replica.stats"),
  replicaId: ReplicaWire.fields.id,
});
export type ReplicaStatsQuery = typeof ReplicaStatsQuery.Type;

const Counter = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
export const ReplicaStats = Schema.Struct({
  cpuSeconds: Counter,
  memoryBytes: Counter,
  ioReadBytes: Counter,
  ioWriteBytes: Counter,
  restarts: Counter,
});
export type ReplicaStats = typeof ReplicaStats.Type;

// spec registry-pull: agent-net gives agent-exec the registry host and the VM's current certificate; agent-exec adds the
// identity key from the vault and writes Podman's client credentials for that host (RAM only, linked from certs.d).
export const RegistryCredentialsQuery = Schema.Struct({
  op: Schema.Literal("registry.credentials"),
  // hostname[:port], lowercase: it names a directory under /etc/containers/certs.d.
  host: Schema.String.check(
    Schema.isPattern(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$/),
  ),
  certificatePem: Schema.String.check(
    Schema.isPattern(
      /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/,
    ),
  ),
});
export type RegistryCredentialsQuery = typeof RegistryCredentialsQuery.Type;

export const ExecQuery = Schema.Union([
  Query("replicas.list"),
  Query("secrets.restore"),
  Query("host.probe"),
  Query("keys.provision"),
  Query("identity.key"),
  ReplicaLogsQuery,
  ReplicaStatsQuery,
  RegistryCredentialsQuery,
  Query("db.backupFacts"),
]);
export type ExecQuery = typeof ExecQuery.Type;

// What agent-net may send: a panel operation or a local query. Names outside both lists are refused by agent-exec.
export const ExecRequest = Schema.Union([AgentOperation, ExecQuery]);
export type ExecRequest = typeof ExecRequest.Type;

// The names an operation or secrets.restore answers with: the operation list and the one query that answers this way.
const ACKNOWLEDGED = [...OPERATION_NAMES, "secrets.restore", "registry.credentials"] as const;

export const EXEC_REQUEST_NAMES: ReadonlyArray<string> = [...OPERATION_NAMES, ...QUERY_NAMES];

// A refusal, with the cause and the fix. agent-exec redacts both before it writes them.
export const ExecRefused = Schema.Struct({
  ok: Schema.Literal(false),
  kind: Schema.String,
  cause: Schema.String,
  fix: Schema.String,
});
export type ExecRefused = typeof ExecRefused.Type;

// The public keys of the VM, made and sealed by agent-exec. The private halves never leave it.
export const VmPublicKeys = Schema.Struct({
  deliveryPublicKey: DeliveryPublicKey,
  identityPublicPem: Schema.String,
  wireguardPublicKey: WireguardPublicKey,
});
export type VmPublicKeys = typeof VmPublicKeys.Type;

// The replies. Each success carries the op it answers, so a caller can read the reply it expects.
// For queries the fields are the query's result. `identity.key` returns the identity private key (PKCS#8, base64): it
// travels over this local socket, which only agent-net can open (see exec-socket.ts), and agent-net keeps it in memory
// for the link's TLS handshake only.
export const HostFacts = Schema.Struct({
  bootedAt: Schema.NullOr(Schema.String),
  podman: Schema.NullOr(Schema.String),
  caddy: Schema.NullOr(Schema.String),
});
export type HostFacts = typeof HostFacts.Type;

export const ExecReply = Schema.Union([
  ExecRefused,
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("replicas.list"),
    replicas: Schema.Array(ReplicaWire),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("host.probe"),
    os: HostOs,
    hardware: Capabilities,
    // Best effort (T047): when the host booted, and the podman and Caddy versions. A fact that cannot be read is null; an older
    // agent-exec sends none.
    facts: Schema.optionalKey(HostFacts),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("keys.provision"),
    keys: VmPublicKeys,
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("identity.key"),
    pkcs8: Schema.String,
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("replica.logs"),
    lines: Schema.Array(AgentLogLine),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("replica.stats"),
    stats: ReplicaStats,
  }),
  // The backup facts of every managed database with backups on this VM (spec 005-database-backup-reliability, FR-007, FR-008, FR-016):
  // the last backup from pgBackRest, the archive state from Postgres, the WAL drop warning from the log. A query, not an operation: it
  // answers with data, and the panel cannot send it. agent-net asks every minute and pushes `facts` with agent.backupFacts. A database
  // that could not be read is named in `unreadable` with the cause, so one broken database never hides the others.
  Schema.Struct({
    ok: Schema.Literal(true),
    op: Schema.Literal("db.backupFacts"),
    facts: Schema.Array(DatabaseBackupFacts).check(Schema.isMaxLength(100)),
    unreadable: Schema.Array(
      Schema.Struct({ databaseId: DatabaseBackupFacts.fields.databaseId, cause: Schema.String }),
    ),
  }),
  // Operations (the panel's, and secrets.restore) answer with their name only. The names are literal, so a reply narrows.
  Schema.Struct({ ok: Schema.Literal(true), op: Schema.Literals(ACKNOWLEDGED) }),
]);
export type ExecReply = typeof ExecReply.Type;
export type ExecSuccess = Exclude<ExecReply, ExecRefused>;
