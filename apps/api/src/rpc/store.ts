import type { AuditEvent, Member, Vm } from "@scalia/contracts";
import type { VmState } from "@scalia/domain";
import { Context } from "effect";
import type { DrainContext } from "evlog";
import { tenantOf } from "@/audit/tenant";
import type { Role } from "@/authz/policy";
import type { RestoreJob } from "@/databases/restore";
import type { OperationRecord } from "@/deploy/operation";
import type { ReleaseStatus } from "@/deploy/release";
import type { HealthCheck } from "@/projects/rules";
import type { SecretVersion } from "@/secrets/versions";
import type { StorageConnection, StorageConnectionInput } from "@/storage/connection";
import type { ReplicaRef } from "@/vms/drain";
import type { RegistrationTokenRecord } from "@/vms/registration";

// ponytail: in-memory only. The Postgres store replaces createInMemoryStore behind this same interface; handlers do not change.

export type Scope = { readonly scopeType: "org" | "project"; readonly scopeId: string };

export type MemberRecord = typeof Member.Type;
export type VmStateName = keyof typeof VmState;
export type VmRecord = Omit<typeof Vm.Type, "state"> & { readonly state: VmStateName };

export type ApiTokenRecord = {
  readonly id: string;
  readonly name: string;
  readonly scope: Scope;
  readonly role: Role;
  readonly tokenHash: string;
  readonly expiresAt: string;
};

export type ProjectRecord = {
  readonly id: string;
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
};

export type EnvironmentRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly kind: "standard" | "preview";
};

// service.create writes the config fields. A record without envId is a scope-only service, as seeded before that path existed.
export type ServiceRecord = {
  readonly id: string;
  readonly scope: Scope;
  readonly envId?: string;
  readonly name?: string;
  readonly port?: number;
  readonly replicas?: number;
  readonly exposed?: boolean;
  readonly healthCheck?: HealthCheck;
  // Resource class name. The data model names no classes yet; service.create stores "default".
  readonly resourceClass?: string;
  // Set only for the custom class: CPU in millicores and memory in MiB.
  readonly cpuMillicores?: number;
  readonly memoryMb?: number;
};

export type DomainRecord = {
  readonly id: string;
  readonly serviceId: string;
  readonly host: string;
  readonly kind: "custom";
  readonly status: string;
  readonly verificationToken: string;
  readonly expectedTxt: string;
};

export type ReleaseRecord = {
  readonly id: string;
  readonly serviceId: string;
  readonly number: number;
  readonly imageDigest: string;
  readonly status: ReleaseStatus;
};

export type StoredOperation = OperationRecord & {
  readonly kind: "deploy" | "rollback";
  readonly targetId: string;
  // Set when the operation ended without completing: the cause and fix the engine reported.
  readonly error?: { readonly cause: string; readonly fix: string };
};

// A secret is one name inside one org or project. Versions are sealed and never edited (secrets/versions.ts).
export type SecretRecord = {
  readonly scopeType: "org" | "project";
  readonly scopeId: string;
  readonly name: string;
  readonly deleted: boolean;
  readonly versions: ReadonlyArray<SecretVersion>;
};

// A storage connection as the org declared it, plus the result of its last validation.
export type StorageRecord = {
  readonly id: string;
  readonly orgId: string;
  readonly name: string;
  readonly declared: StorageConnectionInput;
  readonly connection: StorageConnection;
};

export type DatabaseRecord = {
  readonly id: string;
  readonly envId: string;
  readonly version: string;
  readonly sizeClass: string;
  readonly storageId: string | null;
  readonly status: string;
};

export type RestoreRecord = {
  readonly id: string;
  readonly databaseId: string;
  readonly job: RestoreJob;
};

// The audit trail rows as the contract reads them (AuditEvent). The hash-chain records are kept whole in auditChain.
export type AuditRecord = typeof AuditEvent.Type;

export type Store = {
  readonly members: {
    readonly put: (member: MemberRecord) => Promise<void>;
    readonly list: (scope: Scope) => Promise<ReadonlyArray<MemberRecord>>;
    readonly find: (scope: Scope, userId: string) => Promise<MemberRecord | undefined>;
    readonly remove: (memberId: string) => Promise<void>;
  };
  readonly apiTokens: { readonly insert: (record: ApiTokenRecord) => Promise<void> };
  // Holds the hash only (vms/registration.ts). The handler returns the plain token once and never passes it here.
  readonly registrationTokens: {
    readonly insert: (record: RegistrationTokenRecord) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<RegistrationTokenRecord>>;
  };
  readonly projects: {
    readonly put: (project: ProjectRecord) => Promise<void>;
    readonly get: (projectId: string) => Promise<ProjectRecord | undefined>;
    readonly list: (orgId: string) => Promise<ReadonlyArray<ProjectRecord>>;
  };
  readonly environments: {
    readonly put: (environment: EnvironmentRecord) => Promise<void>;
    readonly get: (environmentId: string) => Promise<EnvironmentRecord | undefined>;
    readonly list: (projectId: string) => Promise<ReadonlyArray<EnvironmentRecord>>;
  };
  readonly services: {
    readonly put: (service: ServiceRecord) => Promise<void>;
    readonly get: (serviceId: string) => Promise<ServiceRecord | undefined>;
    readonly list: (envId: string) => Promise<ReadonlyArray<ServiceRecord>>;
  };
  readonly domains: {
    readonly insert: (record: DomainRecord) => Promise<void>;
    readonly update: (record: DomainRecord) => Promise<void>;
    readonly remove: (domainId: string) => Promise<void>;
    readonly byHost: (host: string) => Promise<DomainRecord | undefined>;
  };
  readonly secrets: {
    readonly get: (scope: Scope, name: string) => Promise<SecretRecord | undefined>;
    readonly list: (scope: Scope) => Promise<ReadonlyArray<SecretRecord>>;
    readonly put: (record: SecretRecord) => Promise<void>;
  };
  readonly storage: {
    readonly put: (record: StorageRecord) => Promise<void>;
    readonly get: (storageId: string) => Promise<StorageRecord | undefined>;
    readonly list: (orgId: string) => Promise<ReadonlyArray<StorageRecord>>;
    readonly remove: (storageId: string) => Promise<void>;
  };
  readonly databases: {
    readonly put: (record: DatabaseRecord) => Promise<void>;
    readonly get: (databaseId: string) => Promise<DatabaseRecord | undefined>;
    readonly usingStorage: (storageId: string) => Promise<ReadonlyArray<DatabaseRecord>>;
    readonly remove: (databaseId: string) => Promise<void>;
  };
  readonly restores: {
    readonly put: (record: RestoreRecord) => Promise<void>;
    readonly get: (restoreId: string) => Promise<RestoreRecord | undefined>;
    // Jobs not yet switched or discarded: what a restart resumes (databases/resume.ts).
    readonly open: () => Promise<ReadonlyArray<RestoreRecord>>;
  };
  readonly vms: {
    readonly put: (vm: VmRecord) => Promise<void>;
    readonly get: (vmId: string) => Promise<VmRecord | undefined>;
    readonly list: () => Promise<ReadonlyArray<VmRecord>>;
  };
  readonly replicas: {
    readonly put: (replica: ReplicaRef) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<ReplicaRef>>;
  };
  readonly releases: {
    readonly put: (release: ReleaseRecord) => Promise<void>;
    readonly list: (serviceId: string) => Promise<ReadonlyArray<ReleaseRecord>>;
  };
  readonly operations: {
    readonly put: (record: StoredOperation) => Promise<void>;
    readonly get: (operationId: string) => Promise<StoredOperation | undefined>;
  };
  readonly audit: {
    readonly append: (record: AuditRecord) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<AuditRecord>>;
  };
  // The drain's records whole (signed fields included), so audit.query and audit.export can check the hash chain (audit/query.ts).
  readonly auditChain: {
    readonly append: (record: DrainContext) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<DrainContext>>;
    // The newest hash of each organization's chain, so a restarted drain links its next record to the stored one.
    readonly heads: () => Promise<ReadonlyMap<string, string>>;
  };
};

export class PanelStore extends Context.Service<PanelStore, Store>()("api/rpc/PanelStore") {}

const secretKey = (scope: Scope, name: string) => `${scope.scopeType}:${scope.scopeId}:${name}`;

// The AAD binding of a secret's versions (secrets/versions.ts). It names the scope and the secret, so a ciphertext cannot move.
export const secretBinding = (scope: Scope, name: string): string =>
  `${scope.scopeType}:${scope.scopeId}/${name}`;

export const createInMemoryStore = (): Store => {
  const members = new Map<string, MemberRecord>();
  const apiTokens = new Map<string, ApiTokenRecord>();
  const projects = new Map<string, ProjectRecord>();
  const environments = new Map<string, EnvironmentRecord>();
  const services = new Map<string, ServiceRecord>();
  const registrationTokens: Array<RegistrationTokenRecord> = [];
  const domains = new Map<string, DomainRecord>();
  const secrets = new Map<string, SecretRecord>();
  const storages = new Map<string, StorageRecord>();
  const databases = new Map<string, DatabaseRecord>();
  const restores = new Map<string, RestoreRecord>();
  const vms = new Map<string, VmRecord>();
  const replicas = new Map<string, ReplicaRef>();
  const releases = new Map<string, ReleaseRecord>();
  const operations = new Map<string, StoredOperation>();
  const audit: Array<AuditRecord> = [];
  const chain: Array<DrainContext> = [];
  const sameScope = (a: Scope, b: Scope) => a.scopeType === b.scopeType && a.scopeId === b.scopeId;

  return {
    members: {
      put: async (member) => {
        members.set(member.id, member);
      },
      list: async (scope) => [...members.values()].filter((m) => sameScope(m, scope)),
      find: async (scope, userId) =>
        [...members.values()].find((m) => sameScope(m, scope) && m.userId === userId),
      remove: async (memberId) => {
        members.delete(memberId);
      },
    },
    apiTokens: {
      insert: async (record) => {
        apiTokens.set(record.id, record);
      },
    },
    projects: {
      put: async (project) => {
        projects.set(project.id, project);
      },
      get: async (projectId) => projects.get(projectId),
      list: async (orgId) => [...projects.values()].filter((p) => p.orgId === orgId),
    },
    environments: {
      put: async (environment) => {
        environments.set(environment.id, environment);
      },
      get: async (environmentId) => environments.get(environmentId),
      list: async (projectId) =>
        [...environments.values()].filter((e) => e.projectId === projectId),
    },
    services: {
      put: async (service) => {
        services.set(service.id, service);
      },
      get: async (serviceId) => services.get(serviceId),
      list: async (envId) => [...services.values()].filter((s) => s.envId === envId),
    },
    registrationTokens: {
      insert: async (record) => {
        registrationTokens.push(record);
      },
      list: async () => [...registrationTokens],
    },
    domains: {
      insert: async (record) => {
        domains.set(record.host, record);
      },
      update: async (record) => {
        domains.set(record.host, record);
      },
      remove: async (domainId) => {
        for (const [host, record] of domains) if (record.id === domainId) domains.delete(host);
      },
      byHost: async (host) => domains.get(host),
    },
    secrets: {
      get: async (scope, name) => secrets.get(secretKey(scope, name)),
      list: async (scope) =>
        [...secrets.values()].filter(
          (s) => s.scopeType === scope.scopeType && s.scopeId === scope.scopeId,
        ),
      put: async (record) => {
        secrets.set(secretKey(record, record.name), record);
      },
    },
    storage: {
      put: async (record) => {
        storages.set(record.id, record);
      },
      get: async (storageId) => storages.get(storageId),
      list: async (orgId) => [...storages.values()].filter((s) => s.orgId === orgId),
      remove: async (storageId) => {
        storages.delete(storageId);
      },
    },
    databases: {
      put: async (record) => {
        databases.set(record.id, record);
      },
      get: async (databaseId) => databases.get(databaseId),
      usingStorage: async (storageId) =>
        [...databases.values()].filter((d) => d.storageId === storageId),
      remove: async (databaseId) => {
        databases.delete(databaseId);
      },
    },
    restores: {
      put: async (record) => {
        restores.set(record.id, record);
      },
      get: async (restoreId) => restores.get(restoreId),
      open: async () =>
        [...restores.values()].filter(
          (record) => record.job.phase !== "switched" && record.job.phase !== "discarded",
        ),
    },
    vms: {
      put: async (vm) => {
        vms.set(vm.id, vm);
      },
      get: async (vmId) => vms.get(vmId),
      list: async () => [...vms.values()],
    },
    replicas: {
      put: async (replica) => {
        replicas.set(replica.id, replica);
      },
      list: async () => [...replicas.values()],
    },
    releases: {
      put: async (release) => {
        releases.set(release.id, release);
      },
      list: async (serviceId) => [...releases.values()].filter((r) => r.serviceId === serviceId),
    },
    operations: {
      put: async (record) => {
        operations.set(record.id, record);
      },
      get: async (operationId) => operations.get(operationId),
    },
    audit: {
      append: async (record) => {
        audit.push(record);
      },
      list: async () => [...audit],
    },
    auditChain: {
      append: async (record) => {
        chain.push(record);
      },
      list: async () => [...chain],
      heads: async () => {
        const newest = new Map<string, string>();
        for (const record of chain) {
          const hash = record.event.audit?.hash;
          if (hash !== undefined) newest.set(tenantOf(record), hash);
        }
        return newest;
      },
    },
  };
};
