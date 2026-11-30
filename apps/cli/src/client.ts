import { Context, Effect, type FileSystem, type Path, Schema, Stream } from "effect";

// One error type for panel failures and for refusals made before a call reaches the panel.
// Every refusal names the cause and the fix so the user never has to guess.
export class PlatError extends Schema.TaggedError<PlatError>()("PlatError", {
  message: Schema.String,
  cause: Schema.Unknown,
  fix: Schema.String,
}) {}

export interface Project {
  readonly name: string;
}

export interface Environment {
  readonly project: string;
  readonly name: string;
}

export interface Service {
  readonly name: string;
  readonly project: string;
  readonly environment: string;
  readonly image: string | null;
  readonly replicas: number;
  readonly port: number | null;
}

export interface Phase {
  readonly name: string;
  readonly status: string;
}

export interface Deployment {
  readonly service: string;
  readonly release: number;
  readonly phases: ReadonlyArray<Phase>;
  // The panel's operation for the rollout: followOperation watches its phases.
  readonly operationId?: string;
}

// The health check the panel probes a service's replicas with.
export interface HealthCheckInput {
  readonly path: string;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
  readonly threshold: number;
}

export interface Release {
  readonly release: number;
  readonly image: string;
  readonly status: string;
  // The panel's release has no creation time; null until it reports one.
  readonly createdAt: string | null;
}

export interface ServiceStatus {
  readonly name: string;
  readonly status: string;
  readonly release: number | null;
}

export interface Metric {
  readonly name: string;
  readonly value: number;
  readonly unit: string;
}

export interface SecretVersion {
  readonly name: string;
  readonly version: number;
}

export interface Secret {
  readonly name: string;
  readonly value: string;
}

export interface Storage {
  readonly name: string;
  readonly endpoint: string;
  readonly bucket: string;
}

export interface Database {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  // Reach from outside is a per-database switch in the panel (spec 002-web FR-056).
  readonly tunnelEnabled: boolean;
}

export interface Restore {
  readonly id: string;
  readonly db: string;
  readonly at: string;
  readonly status: string;
  readonly phases: ReadonlyArray<Phase>;
}

export interface Vm {
  readonly id: string;
  // The name vm get, cordon, drain and token --vm select the VM by.
  readonly name: string;
  readonly status: string;
  readonly cordoned: boolean;
  readonly maintenance: boolean;
  // The host's operating system as one line ("ubuntu 24.04, kernel 6.8.0"); absent until the VM has reported one.
  readonly os?: string;
}

export interface VmToken {
  readonly token: string;
  readonly expiresAt: string;
}

export interface DomainRecord {
  readonly domain: string;
  readonly txt: { readonly name: string; readonly value: string };
}

export interface DomainStatus {
  readonly domain: string;
  readonly certificate: string;
  readonly expiresAt: string | null;
}

export interface AuditEvent {
  readonly at: string;
  readonly actor: string;
  readonly action: string;
  readonly target: string;
}

export interface AuditExport {
  readonly format: string;
  readonly content: string;
}

export interface Member {
  readonly user: string;
  readonly role: string;
}

// The token value is returned only by createToken; the panel never returns it again.
export interface ApiToken {
  readonly id: string;
  readonly name: string;
  readonly token: string;
}

// The live client reads the config file, so calls need the file system and path services; main.ts provides them.
export type PanelRequirements = FileSystem.FileSystem | Path.Path;

type Call<A> = Effect.Effect<A, PlatError, PanelRequirements>;

// One method per panel operation the scalia commands need.
export interface PanelClient {
  createProject(input: { readonly name: string }): Call<Project>;
  listProjects(): Call<ReadonlyArray<Project>>;
  createEnvironment(input: { readonly project: string; readonly name: string }): Call<Environment>;
  listEnvironments(input: { readonly project: string }): Call<ReadonlyArray<Environment>>;
  createService(input: {
    readonly project: string;
    readonly environment: string;
    readonly name: string;
    readonly port: number;
    readonly replicas: number;
    readonly exposed: boolean;
    readonly healthCheck: HealthCheckInput;
    readonly resourceClass: string;
    // Spec 003: the replica's command, its non-root user and its task limit; a replica cannot start until they are recorded.
    readonly command?: ReadonlyArray<string>;
    readonly runUser?: number;
    readonly pidsLimit?: number;
  }): Call<Service>;
  getService(input: { readonly name: string }): Call<Service>;
  updateService(input: {
    readonly name: string;
    readonly replicas?: number;
    readonly port?: number;
  }): Call<Service>;
  deploy(input: { readonly service: string; readonly image: string }): Call<Deployment>;
  rollback(input: { readonly service: string; readonly release: number }): Call<Deployment>;
  listReleases(input: { readonly service: string }): Call<ReadonlyArray<Release>>;
  // The services of <project>/<environment>, each with its live release.
  status(input: { readonly env: string }): Call<ReadonlyArray<ServiceStatus>>;
  // Watches an operation until it ends, calling onPhase on each change; answers with the last phase. error is the cause and
  // fix the panel recorded when the operation did not complete; absent otherwise.
  followOperation(input: {
    readonly operationId: string;
    readonly onPhase: (
      phase: string,
      step: string,
      error?: { readonly cause: string; readonly fix: string },
    ) => Effect.Effect<void>;
  }): Call<string>;
  streamLogs(input: {
    readonly service: string;
    readonly follow: boolean;
    readonly release?: number;
    readonly replica?: string;
  }): Stream.Stream<string, PlatError, PanelRequirements>;
  metrics(input: { readonly service: string }): Call<ReadonlyArray<Metric>>;
  // `service` (<project>/<environment>/<service>) scopes the secret to that service, which delivers it to its replicas;
  // without it the secret belongs to the organization.
  setSecret(input: {
    readonly name: string;
    readonly value: string;
    readonly service?: string | undefined;
  }): Call<SecretVersion>;
  revealSecret(input: {
    readonly name: string;
    readonly service?: string | undefined;
  }): Call<Secret>;
  listSecrets(input: { readonly service?: string | undefined }): Call<ReadonlyArray<SecretVersion>>;
  deleteSecret(input: { readonly name: string; readonly service?: string | undefined }): Call<void>;
  // The credential is an organization secret whose value is {"accessKeyId": "...", "secretAccessKey": "..."}.
  connectStorage(input: {
    readonly name: string;
    readonly endpoint: string;
    readonly bucket: string;
    readonly region: string;
    readonly credentialSecretName: string;
    readonly objectLock: boolean;
    readonly prefix?: string | undefined;
  }): Call<Storage>;
  listStorage(): Call<ReadonlyArray<Storage>>;
  removeStorage(input: { readonly name: string }): Call<void>;
  // Databases are named by their id; `env` is <project>/<environment>, `storage` a connection name.
  createDatabase(input: {
    readonly env: string;
    readonly version: string;
    readonly sizeClass: string;
    readonly storage?: string | undefined;
  }): Call<Database>;
  getDatabase(input: { readonly id: string }): Call<Database>;
  deleteDatabase(input: { readonly id: string }): Call<void>;
  restoreDatabase(input: { readonly db: string; readonly at: string }): Call<Restore>;
  confirmRestore(input: { readonly id: string }): Call<Restore>;
  discardRestore(input: { readonly id: string }): Call<Restore>;
  listVms(): Call<ReadonlyArray<Vm>>;
  getVm(input: { readonly vm: string }): Call<Vm>;
  // `roles` the VM registers with (worker, edge); the token lives 24 h.
  // vm: the name of an existing VM to enroll again (spec vm-reenroll); its roles are used and `roles` is ignored.
  issueVmToken(input: {
    readonly roles: ReadonlyArray<string>;
    readonly vm?: string;
  }): Call<VmToken>;
  uncordonVm(input: { readonly vm: string }): Call<Vm>;
  cordonVm(input: { readonly vm: string }): Call<Vm>;
  drainVm(input: { readonly vm: string }): Call<Vm>;
  setVmMaintenance(input: { readonly vm: string; readonly enabled: boolean }): Call<Vm>;
  decommissionVm(input: { readonly vm: string }): Call<void>;
  // `service` is a service reference, <project>/<environment>/<service>.
  addDomain(input: { readonly domain: string; readonly service: string }): Call<DomainRecord>;
  domainStatus(input: { readonly domain: string; readonly service: string }): Call<DomainStatus>;
  verifyDomain(input: { readonly domain: string; readonly service: string }): Call<DomainStatus>;
  removeDomain(input: { readonly domain: string; readonly service: string }): Call<void>;
  queryAudit(input: {
    readonly limit: number;
    readonly since?: string;
    readonly actor?: string;
  }): Call<ReadonlyArray<AuditEvent>>;
  exportAudit(input: { readonly format: string; readonly since?: string }): Call<AuditExport>;
  setMember(input: { readonly user: string; readonly role: string }): Call<Member>;
  removeMember(input: { readonly user: string }): Call<void>;
  // `project` scopes the token to that project; without it, to the organization. It expires after `days` (1 to 365).
  getOrg(): Call<{ readonly id: string; readonly name: string; readonly slug: string }>;
  createToken(input: {
    readonly name: string;
    readonly role: string;
    readonly days: number;
    readonly project?: string | undefined;
  }): Call<ApiToken>;
  revokeToken(input: { readonly id: string }): Call<void>;
}

// Commands yield this service; main.ts provides it, tests provide a fake.
export class PanelService extends Context.Service<PanelService, PanelClient>()("PanelClient") {}

const notConnected = new PlatError({
  message: "not connected to a panel yet",
  cause: "This VM has no panel connection yet, so there is nothing to send the request to.",
  fix: "Connect this VM to a panel with `scalia login` once the panel connection exists.",
});

const failNotConnected = Effect.fail(notConnected);

// Used until the panel RPC client exists: every call fails with the same clear error.
export const NotConnectedClient: PanelClient = {
  createProject: () => failNotConnected,
  listProjects: () => failNotConnected,
  createEnvironment: () => failNotConnected,
  listEnvironments: () => failNotConnected,
  createService: () => failNotConnected,
  getService: () => failNotConnected,
  updateService: () => failNotConnected,
  deploy: () => failNotConnected,
  rollback: () => failNotConnected,
  listReleases: () => failNotConnected,
  status: () => failNotConnected,
  followOperation: () => failNotConnected,
  streamLogs: () => Stream.fail(notConnected),
  metrics: () => failNotConnected,
  setSecret: () => failNotConnected,
  revealSecret: () => failNotConnected,
  listSecrets: () => failNotConnected,
  deleteSecret: () => failNotConnected,
  connectStorage: () => failNotConnected,
  listStorage: () => failNotConnected,
  removeStorage: () => failNotConnected,
  createDatabase: () => failNotConnected,
  getDatabase: () => failNotConnected,
  deleteDatabase: () => failNotConnected,
  restoreDatabase: () => failNotConnected,
  confirmRestore: () => failNotConnected,
  discardRestore: () => failNotConnected,
  listVms: () => failNotConnected,
  getVm: () => failNotConnected,
  issueVmToken: () => failNotConnected,
  uncordonVm: () => failNotConnected,
  cordonVm: () => failNotConnected,
  drainVm: () => failNotConnected,
  setVmMaintenance: () => failNotConnected,
  decommissionVm: () => failNotConnected,
  addDomain: () => failNotConnected,
  domainStatus: () => failNotConnected,
  verifyDomain: () => failNotConnected,
  removeDomain: () => failNotConnected,
  queryAudit: () => failNotConnected,
  exportAudit: () => failNotConnected,
  setMember: () => failNotConnected,
  removeMember: () => failNotConnected,
  createToken: () => failNotConnected,
  getOrg: () => failNotConnected,
  revokeToken: () => failNotConnected,
};
