import type { AuditEvent, Member, Vm } from "@scalia/contracts";
import type { VmState } from "@scalia/domain";
import { Context } from "effect";
import type { Role } from "@/authz/policy";
import type { OperationRecord } from "@/deploy/operation";
import type { ReleaseStatus } from "@/deploy/release";
import type { HealthCheck } from "@/projects/rules";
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
};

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
    readonly byHost: (host: string) => Promise<DomainRecord | undefined>;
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
  readonly operations: { readonly put: (record: StoredOperation) => Promise<void> };
  readonly audit: {
    readonly append: (event: AuditRecord) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<AuditRecord>>;
  };
};

export class PanelStore extends Context.Service<PanelStore, Store>()("api/rpc/PanelStore") {}

export const createInMemoryStore = (): Store => {
  const members = new Map<string, MemberRecord>();
  const apiTokens = new Map<string, ApiTokenRecord>();
  const projects = new Map<string, ProjectRecord>();
  const environments = new Map<string, EnvironmentRecord>();
  const services = new Map<string, ServiceRecord>();
  const registrationTokens: Array<RegistrationTokenRecord> = [];
  const domains = new Map<string, DomainRecord>();
  const vms = new Map<string, VmRecord>();
  const replicas = new Map<string, ReplicaRef>();
  const releases: Array<ReleaseRecord> = [];
  const operations = new Map<string, StoredOperation>();
  const audit: Array<AuditRecord> = [];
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
      byHost: async (host) => domains.get(host),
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
        releases.push(release);
      },
      list: async (serviceId) => releases.filter((r) => r.serviceId === serviceId),
    },
    operations: {
      put: async (record) => {
        operations.set(record.id, record);
      },
    },
    audit: {
      append: async (event) => {
        audit.push(event);
      },
      list: async () => [...audit],
    },
  };
};
