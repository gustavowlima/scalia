import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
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

const IdempotencyKey = Schema.optionalKey(Schema.String);
const Role = Schema.Literals(["owner", "admin", "deployer", "viewer", "secret-reader"]);
const ScopeType = Schema.Literals(["org", "project"]);
const HealthCheck = Schema.Struct({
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
});
export const Member = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  role: Role,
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
});
export const Release = Schema.Struct({
  id: Schema.String,
  serviceId: Schema.String,
  number: Schema.Int,
  imageDigest: Schema.String,
  status: Schema.String,
});
export const SecretMeta = Schema.Struct({
  name: Schema.String,
  scopeType: ScopeType,
  scopeId: Schema.String,
  version: Schema.Int,
});
export const SecretValue = Schema.Struct({ name: Schema.String, value: Schema.String });
export const StorageConnection = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  endpoint: Schema.String,
  bucket: Schema.String,
  status: Schema.String,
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
});
export const LogLine = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.Int,
  replicaId: Schema.String,
  at: Schema.String,
  line: Schema.String,
});
export const MetricPoint = Schema.Struct({ at: Schema.String, value: Schema.Number });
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
});
export type LogsTailRequest = typeof LogsTailRequest.Type;

export const LogsQueryRequest = Schema.Struct({
  serviceId: Schema.String,
  releaseNumber: Schema.optionalKey(Schema.Int),
  replicaId: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
});
export type LogsQueryRequest = typeof LogsQueryRequest.Type;

export const MetricsQueryRequest = Schema.Struct({
  serviceId: Schema.String,
  series: Schema.String,
  from: Schema.String,
  to: Schema.String,
});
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
    success: Operation,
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
);

export type PanelRpcs = RpcGroup.Rpcs<typeof PanelRpc>;
