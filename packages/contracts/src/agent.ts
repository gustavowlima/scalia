import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AgentOperation, OS_DIGEST } from "./agent-operations";

export { OS_DIGEST };

// Agent-to-panel contract over mTLS; the agent always initiates the connection (ADR-007).
// The panel never sends commands: only desired state and operations from the closed list, sent as numbered
// events on the agent.sync stream. The agent acknowledges each event after it has processed it (T028, spike D3).
export const AGENT_RPC_VERSION = "v1" as const;
// The path of the agent link: the panel serves AgentRpc on this path over a WebSocket (ADR-009).
export const AGENT_SYNC_PATH = "/agent/sync" as const;

const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/));

export const ReplicaWire = Schema.Struct({
  id: Id,
  image: Schema.String.check(Schema.isPattern(/^\S{1,512}$/)),
});
export type ReplicaWire = typeof ReplicaWire.Type;

// One DNS record of a (project, environment) address set: the replica of a service, its IP and its health.
export const AddressRecord = Schema.Struct({
  service: Id,
  ip: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F.:]{3,45}$/)),
  healthy: Schema.Boolean,
});
export type AddressRecord = typeof AddressRecord.Type;

// The desired state: a version that only grows, and the replicas of that version.
export const DesiredEvent = Schema.Struct({
  kind: Schema.Literal("desired"),
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  replicas: Schema.Array(ReplicaWire),
});

// One operation from the closed list. The agent answers it with agent.result, keyed by operationId.
export const AgentOperationEvent = Schema.Struct({
  kind: Schema.Literal("operation"),
  operationId: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/)),
  operation: AgentOperation,
});

// The address sets of the projects this VM hosts, keyed "<project>.<environment>". The DNS server answers from them.
export const AddressSetsEvent = Schema.Struct({
  kind: Schema.Literal("address-sets"),
  sets: Schema.Record(Schema.String, Schema.Array(AddressRecord)),
});

export const SyncEvent = Schema.Struct({
  seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  event: Schema.Union([DesiredEvent, AgentOperationEvent, AddressSetsEvent]),
});
export type SyncEvent = typeof SyncEvent.Type;

// Host facts the agent reports at registration (the host's operating system is sent beside them, as HostOs).
export const Capabilities = Schema.Struct({
  kvm: Schema.Boolean,
  vtpm: Schema.Boolean,
  cpus: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  memoryMb: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  diskMb: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

// The renewal answer: a new certificate and its validity window (ISO 8601). The agent checks the window itself.
export const RenewedCertificate = Schema.Struct({
  certificatePem: Schema.String,
  notBefore: Schema.String,
  notAfter: Schema.String,
});
export type RenewedCertificate = typeof RenewedCertificate.Type;

// A refusal the panel sends back on agent.sync or agent.renew: the request cannot be served as asked.
export const AgentRefusal = Schema.Struct({
  _tag: Schema.Literal("AgentRefusal"),
  cause: Schema.String,
});
export type AgentRefusal = typeof AgentRefusal.Type;

// The agent's window of a replica's stdout (ADR-034): the newest lines it holds, pushed to the panel over the link. The
// panel keeps a bounded copy in memory only (observability/log-window.ts); nothing is stored. The panel sets the
// service and the release from the replica's record, so a line carries only its time and text.
export const AgentLogLine = Schema.Struct({
  at: Schema.String.check(Schema.isMaxLength(40)),
  line: Schema.String.check(Schema.isMaxLength(4096)),
});
export type AgentLogLine = typeof AgentLogLine.Type;

export const AgentRpc = RpcGroup.make(
  Rpc.make("agent.sync", {
    payload: Schema.Struct({ fromSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }),
    success: SyncEvent,
    error: AgentRefusal,
    stream: true,
  }),
  Rpc.make("agent.ack", {
    payload: Schema.Struct({ seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }),
    success: Schema.Void,
  }),
  Rpc.make("agent.result", {
    payload: Schema.Struct({
      operationId: AgentOperationEvent.fields.operationId,
      ok: Schema.Boolean,
      cause: Schema.optional(Schema.String),
    }),
    success: Schema.Void,
  }),
  Rpc.make("agent.renew", {
    payload: Schema.Struct({ csrPublicKeyPem: Schema.String }),
    success: RenewedCertificate,
    error: AgentRefusal,
  }),
);

// The agent pushes its log window (ADR-034, 002-web FR-023). A group of its own: an agent that predates it still
// implements AgentRpc in full, and the panel serves both groups on one link (agent/route.ts).
export const AgentLogsRpc = RpcGroup.make(
  // Pushes lines of one replica of this VM. The panel refuses a replica that is not on the VM that sent it. `fromSeq` is
  // the agent's sequence number of the first line; the lines that follow are numbered on. A batch resent after a lost
  // reply repeats numbers the panel already holds, and the panel keeps those lines once (agent/logs-batch.ts). `dropped` is
  // the count of lines the agent lost for this replica before this batch (its window was full before they were sent); it
  // is optional so an agent from before the field keeps working, and the panel shows it as a marker line. `missed` is true when
  // lines were lost in a way that cannot be counted (a gap between two reads of the replica's log): the panel says so with no
  // number, so the marker never states a count the agent does not know.
  Rpc.make("agent.logs", {
    payload: Schema.Struct({
      replicaId: Id,
      fromSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      lines: Schema.Array(AgentLogLine).check(Schema.isMaxLength(500)),
      dropped: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      missed: Schema.optional(Schema.Boolean),
      // One value per run of the agent process. With it the panel keeps what it has taken from a replica across connections, so the
      // agent can send its whole window again after a reconnect (a restarted panel then refills its window) without a line being
      // stored twice. An agent that restarts sends a new one, and its numbers start over. Optional: an agent from before it is
      // counted per connection, as it always was.
      session: Schema.optional(Schema.String),
    }),
    success: Schema.Void,
    error: AgentRefusal,
  }),
);

// The agent pushes the resource counters of its replicas (ADR-034, T079), on a connection of its own like the logs. Each
// sample is one replica at one time (milliseconds since the epoch). The panel refuses a replica that is not on the VM that
// sent it, so a VM cannot write another VM's series.
export const AgentMetricSample = Schema.Struct({
  replicaId: Id,
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  cpuSeconds: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  memoryBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  ioReadBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  ioWriteBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  restarts: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type AgentMetricSample = typeof AgentMetricSample.Type;

export const AgentMetricsRpc = RpcGroup.make(
  Rpc.make("agent.metrics", {
    payload: Schema.Struct({
      samples: Schema.Array(AgentMetricSample).check(Schema.isMaxLength(500)),
    }),
    success: Schema.Void,
    error: AgentRefusal,
  }),
);

// The facts of one managed database's backup (spec 005-database-backup-reliability, contracts/rpc.md). Times are ISO 8601 in UTC
// with a trailing Z: pgBackRest and Postgres give such times, and the panel never has to guess a zone. The lag is a duration, so the
// difference between the agent's clock and the panel's never moves an alert. An unknown field is dropped on decode, like in every
// contract here (additive evolution), and a field that breaks the shape refuses the whole report.
const UtcTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/),
);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const DatabaseBackupFacts = Schema.Struct({
  // The id of the database, the same as the instance of db.create. The panel refuses one that is not on the VM that sent it.
  databaseId: Id,
  // Null while the repository has no backup yet.
  lastBackup: Schema.NullOr(
    Schema.Struct({ type: Schema.Literals(["full", "diff", "incr"]), finishedAt: UtcTime }),
  ),
  // The end of the latest FULL backup, which can be older than lastBackup. It closes a WAL gap: only a full backup does (FR-018), and a
  // differential or incremental made in the same minute would hide it if the report carried only the latest backup.
  lastFullBackupAt: Schema.NullOr(UtcTime),
  archive: Schema.Struct({
    // How long the oldest WAL segment waiting to be archived has waited; 0 when none waits.
    lagSeconds: Count,
    // Postgres' failed_count while the last failure is newer than the last archived segment, and 0 once archiving works again.
    failedSinceLastSuccess: Count,
    lastArchivedAt: Schema.NullOr(UtcTime),
  }),
  // The most recent warning, in the last 30 minutes of the database's log, that pgBackRest dropped WAL (archive-push-queue-max).
  walDroppedAt: Schema.NullOr(UtcTime),
});
export type DatabaseBackupFacts = typeof DatabaseBackupFacts.Type;

export const AgentBackupFactsPayload = Schema.Struct({
  facts: Schema.Array(DatabaseBackupFacts).check(Schema.isMaxLength(100)),
});

// Pushed by the agent every minute, on a connection of its own like the metrics (apps/agent/src/net/backup-facts-push.ts).
export const AgentBackupFactsRpc = RpcGroup.make(
  Rpc.make("agent.backupFacts", {
    payload: AgentBackupFactsPayload,
    success: Schema.Void,
    error: AgentRefusal,
  }),
);

// Registration (FR-060): the one-time call a new VM makes over HTTPS, before it has a certificate. The agent sends the
// token it was issued, the public half of its CSR key, its host facts, the OS image digest, and the two public keys the
// panel needs: the P-256 delivery key (secret bundles are sealed to it) and the WireGuard public key (the peer key).
// Both keys are generated on the VM and their private halves never leave it.
export const AGENT_REGISTER_PATH = "/agent/register" as const;

// A raw P-256 point: 65 bytes, base64 (88 characters with one padding sign), starting with 0x04 on the VM.
export const DeliveryPublicKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{87}=$/));
// A WireGuard (Curve25519) public key: 32 bytes, base64 (44 characters).
export const WireguardPublicKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{43}=$/));

// The host's operating system, for display only (spec os-agnostic-hosts): /etc/os-release ID and VERSION_ID, and uname -r. A
// change of any of them (a routine upgrade) is not drift. version is empty on a rolling distribution without VERSION_ID.
export const HostOs = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9._-]{1,64}$/)),
  version: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~+-]{0,64}$/)),
  kernel: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~+-]{1,128}$/)),
});
export type HostOs = typeof HostOs.Type;

export const AgentRegistrationRequest = Schema.Struct({
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  csrPublicKeyPem: Schema.String.check(
    Schema.isPattern(/^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/),
  ),
  os: HostOs,
  hardware: Capabilities,
  deliveryPublicKey: DeliveryPublicKey,
  wireguardPublicKey: WireguardPublicKey,
});
export type AgentRegistrationRequest = typeof AgentRegistrationRequest.Type;

// The panel's answer: the certificate for the CSR key, the VM id it assigned, and the panel version.
export const AgentRegistrationResponse = Schema.Struct({
  certificatePem: Schema.String.check(
    Schema.isPattern(/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/),
  ),
  vmId: Schema.String.check(Schema.isMinLength(1)),
  panelVersion: Schema.String.check(Schema.isMinLength(1)),
});
export type AgentRegistrationResponse = typeof AgentRegistrationResponse.Type;
