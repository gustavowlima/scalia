import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { HostOs } from "./agent";
import {
  Conflict,
  DuplicateRequest,
  Forbidden,
  NotFound,
  Unauthenticated,
  ValidationError,
} from "./errors";

// Public contract of the panel (CLI and API clients), version v1.
// Source of truth: specs/001-foundation-mvp/contracts/rpc.md. Breaking change = new procedure or new version.
export const PANEL_RPC_VERSION = "v1" as const;

// Field patterns mirror packages/domain/src/schemas.ts. Kept local because @scalia/domain is not a dependency of this package.
const SlugField = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{3,40}$/));
const SecretNameField = Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/));
const ImageDigestField = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const PortField = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }));
const ReplicasField = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
// Platform values of a replica (spec 003). The repository is a path with no tag or digest; its host may carry a port.
const RepositoryField = Schema.String.check(
  Schema.isPattern(/^[a-z0-9.-]+(:[0-9]+)?(\/[a-z0-9._-]+)+$/),
);
// At least one argument, at most 64; the 4096-character total is checked by the procedure (it names the field).
const CommandField = Schema.Array(Schema.String.check(Schema.isMinLength(1))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);
// 0 is refused: it is root.
const RunUserField = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 }));
const PidsLimitField = Schema.Int.check(Schema.isBetween({ minimum: 256, maximum: 4096 }));

const IdempotencyKey = Schema.optionalKey(Schema.String);
const Role = Schema.Literals(["owner", "admin", "deployer", "viewer", "secret-reader"]);
// "service" was added by spec 002-web (D-4): scopeId is then the service id. Widening a literal is additive for v1 readers.
const ScopeType = Schema.Literals(["org", "project", "service"]);
export const HealthCheck = Schema.Struct({
  path: Schema.String,
  intervalSeconds: Schema.Int,
  timeoutSeconds: Schema.Int,
  threshold: Schema.Int,
});

// Procedure-specific errors named in rpc.md. Every error carries cause and fix (FR-072).
const Explained = { cause: Schema.String, fix: Schema.String };

export class SlugTaken extends Schema.TaggedError<SlugTaken>()("SlugTaken", Explained) {}
export class LastOwner extends Schema.TaggedError<LastOwner>()("LastOwner", Explained) {}
export class ExpiryRequired extends Schema.TaggedError<ExpiryRequired>()(
  "ExpiryRequired",
  Explained,
) {}
export class ImageNotDigest extends Schema.TaggedError<ImageNotDigest>()(
  "ImageNotDigest",
  Explained,
) {}
export class SignatureInvalid extends Schema.TaggedError<SignatureInvalid>()(
  "SignatureInvalid",
  Explained,
) {}
export class NoCapacity extends Schema.TaggedError<NoCapacity>()("NoCapacity", Explained) {}
export class ReleaseNotRetained extends Schema.TaggedError<ReleaseNotRetained>()(
  "ReleaseNotRetained",
  Explained,
) {}
export class RecentMfaRequired extends Schema.TaggedError<RecentMfaRequired>()(
  "RecentMfaRequired",
  Explained,
) {}
export class StorageTestFailed extends Schema.TaggedError<StorageTestFailed>()(
  "StorageTestFailed",
  Explained,
) {}
export class InUse extends Schema.TaggedError<InUse>()("InUse", Explained) {}
export class StorageRequired extends Schema.TaggedError<StorageRequired>()(
  "StorageRequired",
  Explained,
) {}
export class OutsideRetention extends Schema.TaggedError<OutsideRetention>()(
  "OutsideRetention",
  Explained,
) {}
export class DrainWouldBreakAvailability extends Schema.TaggedError<DrainWouldBreakAvailability>()(
  "DrainWouldBreakAvailability",
  Explained,
) {}
export class HostTaken extends Schema.TaggedError<HostTaken>()("HostTaken", Explained) {}
export class NotVerified extends Schema.TaggedError<NotVerified>()("NotVerified", Explained) {}
export class RateLimited extends Schema.TaggedError<RateLimited>()("RateLimited", Explained) {}

// Errors every panel procedure can return, plus the procedure-specific ones passed in.
const CommonErrors = [
  Unauthenticated,
  Forbidden,
  NotFound,
  Conflict,
  ValidationError,
  DuplicateRequest,
];
const withCommonErrors = <const S extends ReadonlyArray<Schema.Top>>(...specific: S) =>
  Schema.Union([...CommonErrors, ...specific]);

// Entities returned by procedures. Secret values appear only in SecretValue (secret.reveal).
export const Org = Schema.Struct({ id: Schema.String, name: Schema.String, slug: Schema.String });
export const Project = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
export const Environment = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["standard", "preview"]),
});
export const Service = Schema.Struct({
  id: Schema.String,
  envId: Schema.String,
  name: Schema.String,
  port: Schema.Int,
  replicas: Schema.Int,
  exposed: Schema.Boolean,
  healthCheck: HealthCheck,
  // Platform values (spec 003, FR-010): optional, absent until recorded. Readers of the service see them.
  command: Schema.optionalKey(CommandField),
  runUser: Schema.optionalKey(RunUserField),
  pidsLimit: Schema.optionalKey(PidsLimitField),
});
export const Member = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  role: Role,
  // Added by spec 002-web: the person's display name, so member lists show a name next to the email-free id.
  name: Schema.optionalKey(Schema.String),
});
// token is returned only by apiToken.create, once.
export const ApiTokenCreated = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  expiresAt: Schema.String,
});
export const ApiTokenRevoked = Schema.Struct({ id: Schema.String, revokedAt: Schema.String });
export const Operation = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["deploy", "rollback", "restore", "drain", "decommission", "cert"]),
  targetId: Schema.String,
  phase: Schema.String,
});
export const OperationEvent = Schema.Struct({
  operationId: Schema.String,
  phase: Schema.String,
  step: Schema.String,
  // What stopped the operation, as the panel recorded it. Optional: only an operation that did not complete has one, and a
  // client shows it instead of guessing the cause (bug deploy-failure-cause).
  error: Schema.optional(Schema.Struct({ cause: Schema.String, fix: Schema.String })),
});
export const Release = Schema.Struct({
  id: Schema.String,
  serviceId: Schema.String,
  number: Schema.Int,
  imageDigest: Schema.String,
  status: Schema.String,
  // Spec 003 (FR-001): absent for releases created before the field existed.
  repository: Schema.optionalKey(Schema.String),
});
export const SecretMeta = Schema.Struct({
  name: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  version: Schema.Int,
});
export const SecretValue = Schema.Struct({ name: Schema.String, value: Schema.String });
// The three optional fields were added by spec 002-web (FR-026): Object Lock warning, last connection test, and the
// databases that depend on the storage (the InUse list).
export const StorageConnection = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  endpoint: Schema.String,
  bucket: Schema.String,
  status: Schema.String,
  objectLock: Schema.optionalKey(Schema.Boolean),
  lastTested: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dependents: Schema.optionalKey(Schema.Array(Schema.String)),
});
export const StorageTestResult = Schema.Struct({
  storageId: Schema.String,
  passed: Schema.Boolean,
  detail: Schema.String,
});
export const ManagedDatabase = Schema.Struct({
  id: Schema.String,
  envId: Schema.String,
  version: Schema.String,
  sizeClass: Schema.String,
  storageId: Schema.NullOr(Schema.String),
  status: Schema.String,
});
export const RestoreJob = Schema.Struct({
  id: Schema.String,
  databaseId: Schema.String,
  pointInTime: Schema.String,
  status: Schema.String,
});
export const Vm = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  roles: Schema.Array(Schema.String),
  state: Schema.String,
  // Added by spec 002-web (FR-033): last heartbeat from the agent (null if never seen) and the versions it reports.
  lastSeenAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  versions: Schema.optionalKey(
    Schema.Struct({
      agent: Schema.NullOr(Schema.String),
      edge: Schema.NullOr(Schema.String),
      docker: Schema.NullOr(Schema.String),
    }),
  ),
  // Added for the server detail (T047), all optional: the capacity the last boot report gave, the VM's mesh address, and when
  // the host booted (the uptime is now minus that).
  capacity: Schema.optionalKey(
    Schema.Struct({ cpus: Schema.Number, memoryMb: Schema.Number, diskMb: Schema.Number }),
  ),
  address: Schema.optionalKey(Schema.NullOr(Schema.String)),
  bootedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // The host's operating system from its last report, for display (spec os-agnostic-hosts); absent until a report has one.
  os: Schema.optionalKey(HostOs),
});
// One service that runs replicas on a VM (vm.services, spec 002-web FR-033). The fields after `status` are added for
// the Services tab (T047); each is optional, so a panel that does not send them stays valid.
export const VmService = Schema.Struct({
  serviceId: Schema.String,
  name: Schema.String,
  replicas: Schema.Int,
  status: Schema.String,
  project: Schema.optionalKey(Schema.String),
  environment: Schema.optionalKey(Schema.String),
  // Every replica of the service, on any server.
  totalReplicas: Schema.optionalKey(Schema.Int),
  // Drain preview: whether these replicas could move to another worker. moveBlock is the planner's cause and fix
  // when they could not (it is absent when movable is true).
  movable: Schema.optionalKey(Schema.Boolean),
  moveBlock: Schema.optionalKey(Schema.Struct({ cause: Schema.String, fix: Schema.String })),
});
// Registration token is returned once; only its hash is stored (FR-060).
export const RegistrationToken = Schema.Struct({ token: Schema.String, expiresAt: Schema.String });
export const Domain = Schema.Struct({
  id: Schema.String,
  serviceId: Schema.String,
  host: Schema.String,
  kind: Schema.Literals(["auto", "custom"]),
  status: Schema.String,
  expectedTxt: Schema.String,
  // Added by spec 002-web (FR-024): when the current certificate expires, null until one is issued.
  certExpiresAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
// The DNS record a user creates to prove control of a custom domain (T082). One definition for the panel and the CLI.
export const domainTxtName = (host: string): string => `_scalia-verify.${host}`;
export const LogLine = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.Int,
  replicaId: Schema.String,
  at: Schema.String,
  line: Schema.String,
  // Added by 002-web: the panel's sequence number of the line within its replica (logs.tail resumes after it with `after`).
  seq: Schema.optionalKey(Schema.Int),
});
// replica is added by spec 002-web (FR-023): metrics are read per replica.
export const MetricPoint = Schema.Struct({
  at: Schema.String,
  value: Schema.Number,
  replica: Schema.optionalKey(Schema.String),
});
export const AuditEvent = Schema.Struct({
  id: Schema.String,
  actor: Schema.String,
  action: Schema.String,
  target: Schema.String,
  result: Schema.String,
  at: Schema.String,
});

// Request payloads. Each mutation accepts idempotencyKey (FR-014).
export const OrgGetRequest = Schema.Struct({ orgId: Schema.String });
export type OrgGetRequest = typeof OrgGetRequest.Type;

export const ProjectListRequest = Schema.Struct({ orgId: Schema.String });
export type ProjectListRequest = typeof ProjectListRequest.Type;

export const ProjectCreateRequest = Schema.Struct({
  orgId: Schema.String,
  name: Schema.String,
  slug: SlugField,
  idempotencyKey: IdempotencyKey,
});
export type ProjectCreateRequest = typeof ProjectCreateRequest.Type;

export const EnvListRequest = Schema.Struct({ projectId: Schema.String });
export type EnvListRequest = typeof EnvListRequest.Type;

export const EnvCreateRequest = Schema.Struct({
  projectId: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["standard", "preview"]),
  idempotencyKey: IdempotencyKey,
});
export type EnvCreateRequest = typeof EnvCreateRequest.Type;

export const ServiceGetRequest = Schema.Struct({ serviceId: Schema.String });
export type ServiceGetRequest = typeof ServiceGetRequest.Type;

// Mirrors ResourceClassName in packages/domain/src/resource-classes.ts (this package does not depend on @scalia/domain).
// The API sizes the class and refuses out-of-bounds custom values with cause and fix, so the numbers are plain integers here.
// PROPOSED default: "small" when resourceClass is omitted (the handler applies it).
const ResourceClassField = Schema.Literals(["nano", "micro", "small", "medium", "large", "custom"]);
export const ServiceCreateRequest = Schema.Struct({
  envId: Schema.String,
  name: SlugField,
  port: PortField,
  replicas: ReplicasField,
  exposed: Schema.Boolean,
  healthCheck: HealthCheck,
  resourceClass: Schema.optionalKey(ResourceClassField),
  // Read only when resourceClass is "custom".
  cpuMillicores: Schema.optionalKey(Schema.Int),
  memoryMb: Schema.optionalKey(Schema.Int),
  // Spec 003 (FR-002, FR-004, FR-005): optional at creation, required before a replica can start.
  command: Schema.optionalKey(CommandField),
  runUser: Schema.optionalKey(RunUserField),
  pidsLimit: Schema.optionalKey(PidsLimitField),
  idempotencyKey: IdempotencyKey,
});
export type ServiceCreateRequest = typeof ServiceCreateRequest.Type;

// service.create returns the class it stored, and the two numbers for a custom service.
const ServiceCreated = Schema.Struct({
  ...Service.fields,
  resourceClass: ResourceClassField,
  cpuMillicores: Schema.optionalKey(Schema.Int),
  memoryMb: Schema.optionalKey(Schema.Int),
});

export const ServiceUpdateRequest = Schema.Struct({
  serviceId: Schema.String,
  port: Schema.optionalKey(PortField),
  replicas: Schema.optionalKey(ReplicasField),
  exposed: Schema.optionalKey(Schema.Boolean),
  healthCheck: Schema.optionalKey(HealthCheck),
  // The platform values (spec 003); with the settings above, every field is recorded and takes effect at the next deploy.
  command: Schema.optionalKey(CommandField),
  runUser: Schema.optionalKey(RunUserField),
  pidsLimit: Schema.optionalKey(PidsLimitField),
  idempotencyKey: IdempotencyKey,
});
export type ServiceUpdateRequest = typeof ServiceUpdateRequest.Type;

export const MemberSetRequest = Schema.Struct({
  scopeType: ScopeType,
  scopeId: Schema.String,
  userId: Schema.String,
  role: Role,
  idempotencyKey: IdempotencyKey,
});
export type MemberSetRequest = typeof MemberSetRequest.Type;

export const MemberRemoveRequest = Schema.Struct({
  scopeType: ScopeType,
  scopeId: Schema.String,
  userId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type MemberRemoveRequest = typeof MemberRemoveRequest.Type;

export const ApiTokenCreateRequest = Schema.Struct({
  name: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  role: Role,
  expiresAt: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type ApiTokenCreateRequest = typeof ApiTokenCreateRequest.Type;

export const ApiTokenRevokeRequest = Schema.Struct({
  tokenId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type ApiTokenRevokeRequest = typeof ApiTokenRevokeRequest.Type;

export const DeployStartRequest = Schema.Struct({
  serviceId: Schema.String,
  imageDigest: ImageDigestField,
  // Spec 003 (FR-001): the repository the digest belongs to. Required for a new release.
  repository: RepositoryField,
  idempotencyKey: IdempotencyKey,
});
export type DeployStartRequest = typeof DeployStartRequest.Type;

export const ReleaseListRequest = Schema.Struct({ serviceId: Schema.String });
export type ReleaseListRequest = typeof ReleaseListRequest.Type;

export const DeployRollbackRequest = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.Int,
  idempotencyKey: IdempotencyKey,
});
export type DeployRollbackRequest = typeof DeployRollbackRequest.Type;

export const OperationWatchRequest = Schema.Struct({ operationId: Schema.String });
export type OperationWatchRequest = typeof OperationWatchRequest.Type;

export const SecretListRequest = Schema.Struct({ scopeType: ScopeType, scopeId: Schema.String });
export type SecretListRequest = typeof SecretListRequest.Type;

export const SecretSetRequest = Schema.Struct({
  scopeType: ScopeType,
  scopeId: Schema.String,
  name: SecretNameField,
  value: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type SecretSetRequest = typeof SecretSetRequest.Type;

export const SecretDeleteRequest = Schema.Struct({
  scopeType: ScopeType,
  scopeId: Schema.String,
  name: SecretNameField,
  idempotencyKey: IdempotencyKey,
});
export type SecretDeleteRequest = typeof SecretDeleteRequest.Type;

export const SecretRevealRequest = Schema.Struct({
  scopeType: ScopeType,
  scopeId: Schema.String,
  name: SecretNameField,
});
export type SecretRevealRequest = typeof SecretRevealRequest.Type;

export const StorageConnectRequest = Schema.Struct({
  orgId: Schema.String,
  name: Schema.String,
  endpoint: Schema.String,
  bucket: Schema.String,
  region: Schema.String,
  prefix: Schema.optionalKey(Schema.String),
  credentialSecretName: SecretNameField,
  objectLock: Schema.Boolean,
  idempotencyKey: IdempotencyKey,
});
export type StorageConnectRequest = typeof StorageConnectRequest.Type;

export const StorageValidateRequest = Schema.Struct({
  storageId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type StorageValidateRequest = typeof StorageValidateRequest.Type;

export const StorageListRequest = Schema.Struct({ orgId: Schema.String });
export type StorageListRequest = typeof StorageListRequest.Type;

export const StorageRemoveRequest = Schema.Struct({
  storageId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type StorageRemoveRequest = typeof StorageRemoveRequest.Type;

export const DatabaseCreateRequest = Schema.Struct({
  envId: Schema.String,
  version: Schema.String,
  sizeClass: Schema.String,
  storageId: Schema.optionalKey(Schema.String),
  idempotencyKey: IdempotencyKey,
});
export type DatabaseCreateRequest = typeof DatabaseCreateRequest.Type;

export const DatabaseGetRequest = Schema.Struct({ databaseId: Schema.String });
export type DatabaseGetRequest = typeof DatabaseGetRequest.Type;

export const DatabaseDeleteRequest = Schema.Struct({
  databaseId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type DatabaseDeleteRequest = typeof DatabaseDeleteRequest.Type;

export const DatabaseRestoreRequest = Schema.Struct({
  databaseId: Schema.String,
  pointInTime: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type DatabaseRestoreRequest = typeof DatabaseRestoreRequest.Type;

export const RestoreConfirmRequest = Schema.Struct({
  restoreId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type RestoreConfirmRequest = typeof RestoreConfirmRequest.Type;

export const RestoreDiscardRequest = Schema.Struct({
  restoreId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type RestoreDiscardRequest = typeof RestoreDiscardRequest.Type;

export const VmListRequest = Schema.Struct({ orgId: Schema.String });
export type VmListRequest = typeof VmListRequest.Type;

export const VmGetRequest = Schema.Struct({ vmId: Schema.String });
export type VmGetRequest = typeof VmGetRequest.Type;

export const VmActionRequest = Schema.Struct({
  vmId: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type VmActionRequest = typeof VmActionRequest.Type;

export const VmCreateRegistrationTokenRequest = Schema.Struct({
  orgId: Schema.String,
  roles: Schema.Array(Schema.String),
  expiresAt: Schema.String,
  // An existing VM to enroll again (spec vm-reenroll): its certificate is signed anew under the same id. Absent: a new VM.
  vmId: Schema.optional(Schema.String),
  idempotencyKey: IdempotencyKey,
});
export type VmCreateRegistrationTokenRequest = typeof VmCreateRegistrationTokenRequest.Type;

export const DomainAddRequest = Schema.Struct({
  serviceId: Schema.String,
  host: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type DomainAddRequest = typeof DomainAddRequest.Type;

export const DomainVerifyRequest = Schema.Struct({
  serviceId: Schema.String,
  host: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type DomainVerifyRequest = typeof DomainVerifyRequest.Type;

export const DomainRemoveRequest = Schema.Struct({
  serviceId: Schema.String,
  host: Schema.String,
  idempotencyKey: IdempotencyKey,
});
export type DomainRemoveRequest = typeof DomainRemoveRequest.Type;

export const LogsTailRequest = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.optionalKey(Schema.Int),
  replicaId: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
  // Added by 002-web: resume after this sequence number of the replica named by replicaId (sequences are per replica, so
  // it needs replicaId). When absent, the tail reads from `since`.
  after: Schema.optionalKey(Schema.Int),
});
export type LogsTailRequest = typeof LogsTailRequest.Type;

export const LogsQueryRequest = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.optionalKey(Schema.Int),
  replicaId: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
});
export type LogsQueryRequest = typeof LogsQueryRequest.Type;

// v1 callers send no scope and get a service's series. scope "server" reads one VM over a range (FR-033, FR-054).
export const MetricsServiceQueryRequest = Schema.Struct({
  scope: Schema.optionalKey(Schema.Literal("service")),
  serviceId: Schema.String,
  series: Schema.String,
  from: Schema.String,
  to: Schema.String,
});
export const MetricsServerQueryRequest = Schema.Struct({
  scope: Schema.Literal("server"),
  vmId: Schema.String,
  series: Schema.String,
  range: Schema.Literals(["1h", "24h", "7d", "30d"]),
});
export const MetricsQueryRequest = Schema.Union([
  MetricsServiceQueryRequest,
  MetricsServerQueryRequest,
]);
export type MetricsQueryRequest = typeof MetricsQueryRequest.Type;

export const AuditQueryRequest = Schema.Struct({
  orgId: Schema.String,
  scopeType: Schema.optionalKey(ScopeType),
  scopeId: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(Schema.String),
  from: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
});
export type AuditQueryRequest = typeof AuditQueryRequest.Type;

export const AuditExportRequest = AuditQueryRequest;
export type AuditExportRequest = typeof AuditExportRequest.Type;

// Added by spec 002-web (contracts/panel-rpc.md). Additive only: v1 stays valid for the CLI (FR-053).
// Backup schedule of a database (spec 002-web FR-027). The time applies to daily and weekly only; expiry is 1..365 days.
const BackupFullEvery = Schema.Literals(["6h", "12h", "daily", "weekly"]);
export const BackupSchedule = Schema.Struct({
  fullEvery: BackupFullEvery,
  expireAfterDays: Schema.Int,
});
// name and consumers (service ids in the same project, FR-027) are added by spec 002-web.
export const DatabaseSummary = Schema.Struct({
  ...ManagedDatabase.fields,
  lastBackupAt: Schema.NullOr(Schema.String),
  walLagS: Schema.NullOr(Schema.Number),
  backup: Schema.optionalKey(BackupSchedule),
  tunnel: Schema.optionalKey(Schema.Boolean),
  name: Schema.optionalKey(Schema.String),
  consumers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export const Person = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
});
// Never the token itself: it is shown once by apiToken.create. ownerId, ownerName and revoked are added by spec 002-web.
export const ApiTokenMeta = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  role: Role,
  expiresAt: Schema.String,
  ownerId: Schema.optionalKey(Schema.String),
  ownerName: Schema.optionalKey(Schema.String),
  revoked: Schema.optionalKey(Schema.Boolean),
});
export const RecoveryWindow = Schema.Struct({
  oldest: Schema.NullOr(Schema.String),
  latest: Schema.NullOr(Schema.String),
  lastFull: Schema.NullOr(Schema.String),
});
export const OrgSummary = Schema.Struct({
  services: Schema.Int,
  healthy: Schema.Int,
  alerts: Schema.Int,
  servers: Schema.Int,
});

export const ServiceListRequest = Schema.Struct({ envId: Schema.String });
export const DomainListRequest = Schema.Struct({ serviceId: Schema.String });
export const DatabaseListRequest = Schema.Struct({ envId: Schema.String });
export const MemberListRequest = Schema.Struct({ scope: ScopeType, id: Schema.String });
export const PersonFindByEmailRequest = Schema.Struct({ email: Schema.String });
export const ApiTokenListRequest = Schema.Struct({ owner: Schema.optionalKey(Schema.String) });
export const OperationListRequest = Schema.Struct({ resourceId: Schema.String });
export const RestoreListRequest = Schema.Struct({ databaseId: Schema.String });
export const DatabaseUpdateRequest = Schema.Struct({
  id: Schema.String,
  size: Schema.optionalKey(Schema.String),
  backup: Schema.optionalKey(BackupSchedule),
  tunnel: Schema.optionalKey(Schema.Boolean),
  consumers: Schema.optionalKey(Schema.Array(Schema.String)),
  idempotencyKey: IdempotencyKey,
});
export const DatabaseRecoveryWindowRequest = Schema.Struct({ id: Schema.String });
export const OrgSummaryRequest = Schema.Struct({ orgId: Schema.String });
// audit.page: the paged audit query for the web Activity screen; audit.query stays as v1 for the CLI (FR-053, FR-055).
// from (an ISO time, events at or after it) and action are added by spec 002-web (FR-032).
export const AuditPageRequest = Schema.Struct({
  orgId: Schema.String,
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int),
  person: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
  from: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(Schema.String),
});
export const AuditPageEntry = Schema.Struct({ ...AuditEvent.fields, outcome: Schema.String });
export const AuditPage = Schema.Struct({
  events: Schema.Array(AuditPageEntry),
  cursor: Schema.optionalKey(Schema.String),
});

// The CLI sign-in request as its owner sees it (FR-020, T049): the device name the CLI sent and the time the request
// arrived. The device verification (GET /api/auth/device) returns it only to the person the code belongs to. Both are
// null when the request had none (no name sent, or a code issued before these fields existed).
export const DeviceVerification = Schema.Struct({
  deviceName: Schema.NullOr(Schema.String),
  requestedAt: Schema.NullOr(Schema.String),
});
export type DeviceVerification = typeof DeviceVerification.Type;

export const PanelRpc = RpcGroup.make(
  Rpc.make("org.get", { payload: OrgGetRequest, success: Org, error: withCommonErrors() }),

  Rpc.make("project.list", {
    payload: ProjectListRequest,
    success: Schema.Array(Project),
    error: withCommonErrors(),
  }),
  Rpc.make("project.create", {
    payload: ProjectCreateRequest,
    success: Project,
    error: withCommonErrors(SlugTaken),
  }),

  Rpc.make("env.list", {
    payload: EnvListRequest,
    success: Schema.Array(Environment),
    error: withCommonErrors(),
  }),
  Rpc.make("env.create", {
    payload: EnvCreateRequest,
    success: Environment,
    error: withCommonErrors(SlugTaken),
  }),

  Rpc.make("service.get", {
    payload: ServiceGetRequest,
    success: Service,
    error: withCommonErrors(),
  }),
  Rpc.make("service.create", {
    payload: ServiceCreateRequest,
    success: ServiceCreated,
    error: withCommonErrors(SlugTaken),
  }),
  Rpc.make("service.update", {
    payload: ServiceUpdateRequest,
    success: Service,
    error: withCommonErrors(SlugTaken),
  }),

  Rpc.make("member.set", {
    payload: MemberSetRequest,
    success: Member,
    error: withCommonErrors(LastOwner),
  }),
  Rpc.make("member.remove", {
    payload: MemberRemoveRequest,
    success: Member,
    error: withCommonErrors(LastOwner),
  }),

  Rpc.make("apiToken.create", {
    payload: ApiTokenCreateRequest,
    success: ApiTokenCreated,
    error: withCommonErrors(ExpiryRequired),
  }),
  Rpc.make("apiToken.revoke", {
    payload: ApiTokenRevokeRequest,
    success: ApiTokenRevoked,
    error: withCommonErrors(),
  }),

  Rpc.make("deploy.start", {
    payload: DeployStartRequest,
    success: Operation,
    error: withCommonErrors(ImageNotDigest, SignatureInvalid, NoCapacity),
  }),
  Rpc.make("release.list", {
    payload: ReleaseListRequest,
    success: Schema.Array(Release),
    error: withCommonErrors(),
  }),
  Rpc.make("deploy.rollback", {
    payload: DeployRollbackRequest,
    success: Operation,
    error: withCommonErrors(ReleaseNotRetained),
  }),
  Rpc.make("operation.watch", {
    payload: OperationWatchRequest,
    success: OperationEvent,
    error: withCommonErrors(),
    stream: true,
  }),

  Rpc.make("secret.list", {
    payload: SecretListRequest,
    success: Schema.Array(SecretMeta),
    error: withCommonErrors(),
  }),
  Rpc.make("secret.set", {
    payload: SecretSetRequest,
    success: SecretMeta,
    error: withCommonErrors(RecentMfaRequired),
  }),
  Rpc.make("secret.delete", {
    payload: SecretDeleteRequest,
    success: Schema.Void,
    error: withCommonErrors(RecentMfaRequired),
  }),
  Rpc.make("secret.reveal", {
    payload: SecretRevealRequest,
    success: SecretValue,
    error: withCommonErrors(RecentMfaRequired),
  }),

  Rpc.make("storage.connect", {
    payload: StorageConnectRequest,
    success: StorageConnection,
    error: withCommonErrors(StorageTestFailed),
  }),
  Rpc.make("storage.validate", {
    payload: StorageValidateRequest,
    success: StorageTestResult,
    error: withCommonErrors(StorageTestFailed),
  }),
  Rpc.make("storage.list", {
    payload: StorageListRequest,
    success: Schema.Array(StorageConnection),
    error: withCommonErrors(),
  }),
  Rpc.make("storage.remove", {
    payload: StorageRemoveRequest,
    success: Schema.Void,
    error: withCommonErrors(InUse),
  }),

  Rpc.make("database.create", {
    payload: DatabaseCreateRequest,
    success: ManagedDatabase,
    error: withCommonErrors(StorageRequired),
  }),
  Rpc.make("database.get", {
    payload: DatabaseGetRequest,
    success: ManagedDatabase,
    error: withCommonErrors(),
  }),
  Rpc.make("database.delete", {
    payload: DatabaseDeleteRequest,
    success: Schema.Void,
    error: withCommonErrors(),
  }),
  Rpc.make("database.restore", {
    payload: DatabaseRestoreRequest,
    success: RestoreJob,
    error: withCommonErrors(OutsideRetention),
  }),
  Rpc.make("restore.confirm", {
    payload: RestoreConfirmRequest,
    success: RestoreJob,
    error: withCommonErrors(),
  }),
  Rpc.make("restore.discard", {
    payload: RestoreDiscardRequest,
    success: RestoreJob,
    error: withCommonErrors(),
  }),

  Rpc.make("vm.list", {
    payload: VmListRequest,
    success: Schema.Array(Vm),
    error: withCommonErrors(),
  }),
  Rpc.make("vm.get", { payload: VmGetRequest, success: Vm, error: withCommonErrors() }),
  Rpc.make("vm.cordon", { payload: VmActionRequest, success: Vm, error: withCommonErrors() }),
  Rpc.make("vm.uncordon", { payload: VmActionRequest, success: Vm, error: withCommonErrors() }),
  Rpc.make("vm.drain", {
    payload: VmActionRequest,
    success: Operation,
    error: withCommonErrors(DrainWouldBreakAvailability),
  }),
  Rpc.make("vm.maintenance", {
    payload: VmActionRequest,
    success: Vm,
    error: withCommonErrors(),
  }),
  Rpc.make("vm.decommission", {
    payload: VmActionRequest,
    success: Operation,
    error: withCommonErrors(DrainWouldBreakAvailability),
  }),
  Rpc.make("vm.createRegistrationToken", {
    payload: VmCreateRegistrationTokenRequest,
    success: RegistrationToken,
    error: withCommonErrors(),
  }),

  Rpc.make("domain.add", {
    payload: DomainAddRequest,
    success: Domain,
    error: withCommonErrors(HostTaken),
  }),
  Rpc.make("domain.verify", {
    payload: DomainVerifyRequest,
    success: Domain,
    error: withCommonErrors(NotVerified),
  }),
  Rpc.make("domain.remove", {
    payload: DomainRemoveRequest,
    success: Schema.Void,
    error: withCommonErrors(),
  }),

  Rpc.make("logs.tail", {
    payload: LogsTailRequest,
    success: LogLine,
    error: withCommonErrors(RateLimited),
    stream: true,
  }),
  Rpc.make("logs.query", {
    payload: LogsQueryRequest,
    success: Schema.Array(LogLine),
    error: withCommonErrors(RateLimited),
  }),
  Rpc.make("metrics.query", {
    payload: MetricsQueryRequest,
    success: Schema.Array(MetricPoint),
    error: withCommonErrors(),
  }),

  Rpc.make("audit.query", {
    payload: AuditQueryRequest,
    success: Schema.Array(AuditEvent),
    error: withCommonErrors(),
  }),
  Rpc.make("audit.export", {
    payload: AuditExportRequest,
    success: Schema.Array(AuditEvent),
    error: withCommonErrors(),
  }),

  Rpc.make("service.list", {
    payload: ServiceListRequest,
    success: Schema.Array(Service),
    error: withCommonErrors(),
  }),
  Rpc.make("domain.list", {
    payload: DomainListRequest,
    success: Schema.Array(Domain),
    error: withCommonErrors(),
  }),
  Rpc.make("database.list", {
    payload: DatabaseListRequest,
    success: Schema.Array(DatabaseSummary),
    error: withCommonErrors(),
  }),
  Rpc.make("member.list", {
    payload: MemberListRequest,
    success: Schema.Array(Member),
    error: withCommonErrors(),
  }),
  Rpc.make("person.findByEmail", {
    payload: PersonFindByEmailRequest,
    success: Person,
    error: withCommonErrors(),
  }),
  Rpc.make("apiToken.list", {
    payload: ApiTokenListRequest,
    success: Schema.Array(ApiTokenMeta),
    error: withCommonErrors(),
  }),
  Rpc.make("operation.list", {
    payload: OperationListRequest,
    success: Schema.Array(Operation),
    error: withCommonErrors(),
  }),
  Rpc.make("restore.list", {
    payload: RestoreListRequest,
    success: Schema.Array(RestoreJob),
    error: withCommonErrors(),
  }),
  Rpc.make("vm.maintenanceExit", {
    payload: VmActionRequest,
    success: Vm,
    error: withCommonErrors(),
  }),
  Rpc.make("database.update", {
    payload: DatabaseUpdateRequest,
    success: DatabaseSummary,
    error: withCommonErrors(StorageRequired),
  }),
  Rpc.make("database.recoveryWindow", {
    payload: DatabaseRecoveryWindowRequest,
    success: RecoveryWindow,
    error: withCommonErrors(),
  }),
  Rpc.make("org.summary", {
    payload: OrgSummaryRequest,
    success: OrgSummary,
    error: withCommonErrors(),
  }),
  Rpc.make("audit.page", {
    payload: AuditPageRequest,
    success: AuditPage,
    error: withCommonErrors(),
  }),
  Rpc.make("vm.services", {
    payload: VmGetRequest,
    success: Schema.Array(VmService),
    error: withCommonErrors(),
  }),
);

export type PanelRpcs = RpcGroup.Rpcs<typeof PanelRpc>;
