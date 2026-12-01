import type { AuditEvent, BackupSchedule, Capabilities, Member, Vm } from "@scalia/contracts";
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

// "service" scopes secrets (spec 002-web D-4): scopeId is the service id. Members and API tokens stay org or project.
export type Scope = {
  readonly scopeType: "org" | "project" | "service";
  readonly scopeId: string;
};

export type MemberRecord = typeof Member.Type;
export type VmStateName = keyof typeof VmState;
// The hardware the VM reported in its last boot report (kvm, vtpm, cpus, memoryMb, diskMb). Absent until a report arrives.
// The scheduler reads these, so a VM without them has no capacity.
export type VmRecord = Omit<typeof Vm.Type, "state"> & {
  readonly state: VmStateName;
  readonly capabilities?: typeof Capabilities.Type;
  // The VM's /22 block index as text (vm.replica_block): assigned at registration, distinct per VM.
  readonly replicaBlock?: string;
  // The VM's WireGuard address (vm.wg_ip, ipam.nextVmWgIp): assigned at registration; an edge VM is reached at it (FR-008).
  readonly wgIp?: string;
  // The VM's WireGuard public key and the endpoint its peers dial (spec wireguard-mesh, FR-001); absent until registered.
  readonly wgPublicKey?: string;
  readonly wgEndpoint?: string;
};

export type OrgRecord = { readonly id: string; readonly name: string; readonly slug: string };

export type ApiTokenRecord = {
  readonly id: string;
  readonly name: string;
  readonly scope: Scope;
  readonly role: Role;
  readonly tokenHash: string;
  readonly expiresAt: string;
  // Set by apiToken.revoke; a revoked token is refused on its next request (FR-004). Absent while the token is active.
  readonly revokedAt?: string;
  // The person who created the token (spec 002-web FR-043). Absent when the store does not know.
  readonly ownerUserId?: string;
  // The create request's idempotencyKey (bug api-token-idempotency): a repeat with it is refused. Absent when none was sent.
  readonly idempotencyKey?: string;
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
  // The environment's pair index on each VM's /22 block (environment.subnet_alloc): assigned at creation, distinct per environment.
  readonly subnetAlloc?: number;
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
  // Spec 003 (FR-002, FR-004, FR-005): platform values of a replica, absent until recorded. Written as one piece by
  // the platform procedures; the network is not stored (it is the environment's pair).
  readonly command?: readonly string[];
  readonly runUser?: number;
  readonly pidsLimit?: number;
};

export type DomainRecord = {
  readonly id: string;
  readonly serviceId: string;
  readonly host: string;
  readonly kind: "custom";
  readonly status: string;
  readonly verificationToken: string;
  readonly expectedTxt: string;
  // Expiry of the issued certificate (spec 002-web FR-024). Absent or null until one is issued.
  readonly certExpiresAt?: string | null;
};

export type ReleaseRecord = {
  readonly id: string;
  readonly serviceId: string;
  readonly number: number;
  readonly imageDigest: string;
  readonly status: ReleaseStatus;
  // Spec 003 (FR-001): the repository the digest belongs to; absent for releases created before the column.
  readonly imageRepository?: string;
  // specs/web-closing FR-006: the user id of the person who started the deploy; absent for releases made before it.
  readonly createdBy?: string;
};

export type StoredOperation = OperationRecord & {
  readonly kind: "deploy" | "rollback";
  readonly targetId: string;
  // Set when the operation ended without completing: the cause and fix the engine reported.
  readonly error?: { readonly cause: string; readonly fix: string };
  // When each phase began (ISO), written by the store the first time the phase is persisted.
  readonly phaseTimes?: Readonly<Record<string, string>>;
};

// A secret is one name inside one org or project. Versions are sealed and never edited (secrets/versions.ts).
export type SecretRecord = {
  readonly scopeType: "org" | "project" | "service";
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
  // When the connection was last probed (spec 002-web FR-026). Absent until the first test.
  readonly lastTested?: string | null;
};

export type DatabaseRecord = {
  readonly id: string;
  readonly envId: string;
  readonly version: string;
  readonly sizeClass: string;
  readonly storageId: string | null;
  readonly status: string;
  // Set by the backup monitor; absent until the first backup (spec 002-web FR-051).
  readonly lastBackupAt?: string | null;
  readonly walLagS?: number | null;
  // What the agent's reports left on the row (spec 005-database-backup-reliability, data-model.md): the panel's clock at the last report,
  // and the interval with no WAL in the repository after a drop (open while walGapTo is null). Absent until the first report.
  readonly factsReportedAt?: string | null;
  readonly walGapFrom?: string | null;
  readonly walGapTo?: string | null;
  // When the row was created, for the grace of a database's first backup. The Postgres store always sets it; a record put in the
  // in-memory store may not, and the monitor then treats the database as old.
  readonly createdAt?: string;
  // Backup schedule and CLI tunnel switch (spec 002-web FR-027, FR-056). Absent means the schema defaults.
  readonly backup?: typeof BackupSchedule.Type;
  readonly tunnel?: boolean;
  // Services that receive DATABASE_URL, all in the database's project (spec 002-web FR-027).
  readonly consumers?: ReadonlyArray<string>;
};

// A person as Better Auth stores them, for member search by e-mail (spec 002-web FR-050).
export type PersonRecord = { readonly id: string; readonly name: string; readonly email: string };

export type RestoreRecord = {
  readonly id: string;
  readonly databaseId: string;
  readonly job: RestoreJob;
};

// The audit trail rows as the contract reads them (AuditEvent). The hash-chain records are kept whole in auditChain.
export type AuditRecord = typeof AuditEvent.Type;

// What VMs already hold, for an allocation: the replica blocks (as indexes) and the WireGuard addresses.
export type VmHeld = {
  readonly blocks: ReadonlyArray<number>;
  readonly addresses: ReadonlyArray<string>;
};
export type AllocationPick =
  | { readonly ok: true; readonly replicaBlock: string; readonly wgIp: string }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export type Store = {
  readonly members: {
    readonly put: (member: MemberRecord) => Promise<void>;
    readonly list: (scope: Scope) => Promise<ReadonlyArray<MemberRecord>>;
    readonly find: (scope: Scope, userId: string) => Promise<MemberRecord | undefined>;
    readonly remove: (memberId: string) => Promise<void>;
    // Every org and project membership of one person.
    readonly ofUser: (userId: string) => Promise<ReadonlyArray<MemberRecord>>;
  };
  readonly people: {
    readonly byEmail: (email: string) => Promise<PersonRecord | undefined>;
    readonly byId: (userId: string) => Promise<PersonRecord | undefined>;
  };
  readonly apiTokens: {
    readonly insert: (record: ApiTokenRecord) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<ApiTokenRecord>>;
    readonly get: (id: string) => Promise<ApiTokenRecord | undefined>;
    // The authenticator's lookup: the hash is unique, so at most one token matches.
    readonly byHash: (tokenHash: string) => Promise<ApiTokenRecord | undefined>;
    // The token a create request with this idempotencyKey made, if any.
    readonly byIdempotencyKey: (key: string) => Promise<ApiTokenRecord | undefined>;
    readonly revoke: (id: string, revokedAt: string) => Promise<void>;
  };
  // Holds the hash only (vms/registration.ts). The handler returns the plain token once and never passes it here.
  readonly registrationTokens: {
    readonly insert: (record: RegistrationTokenRecord) => Promise<void>;
    readonly list: () => Promise<ReadonlyArray<RegistrationTokenRecord>>;
  };
  // The organization's own record (the Better Auth organization row): its name and slug.
  readonly orgs: {
    readonly get: (orgId: string) => Promise<OrgRecord | undefined>;
    readonly put: (org: OrgRecord) => Promise<void>;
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
    // The pair indexes every environment holds, across all projects (they share VM blocks).
    readonly subnetAllocs: () => Promise<ReadonlyArray<number>>;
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
    readonly list: (serviceId: string) => Promise<ReadonlyArray<DomainRecord>>;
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
    readonly list: (envId: string) => Promise<ReadonlyArray<DatabaseRecord>>;
    readonly remove: (databaseId: string) => Promise<void>;
  };
  readonly restores: {
    readonly put: (record: RestoreRecord) => Promise<void>;
    readonly get: (restoreId: string) => Promise<RestoreRecord | undefined>;
    // Jobs not yet switched or discarded: what a restart resumes (databases/resume.ts).
    readonly open: () => Promise<ReadonlyArray<RestoreRecord>>;
    readonly list: (databaseId: string) => Promise<ReadonlyArray<RestoreRecord>>;
  };
  readonly vms: {
    readonly put: (vm: VmRecord) => Promise<void>;
    readonly get: (vmId: string) => Promise<VmRecord | undefined>;
    readonly list: () => Promise<ReadonlyArray<VmRecord>>;
    // Inserts a new VM with a replica block and a WireGuard address that no VM holds, as one step: the held ones are read, `pick`
    // chooses, and the VM is written, with no other allocation in between (bug vm-address-race). A refused pick inserts nothing.
    readonly allocate: (
      vm: Omit<VmRecord, "replicaBlock" | "wgIp">,
      pick: (held: VmHeld) => AllocationPick,
    ) => Promise<AllocationPick>;
    // Records the agent's contact: writes lastSeenAt only, so a state written meanwhile is kept (bug contact-overwrites-ready).
    // An unknown VM is left alone.
    readonly touch: (vmId: string, at: string) => Promise<void>;
    // The replica blocks every VM holds, as indexes.
    readonly replicaBlocks: () => Promise<ReadonlyArray<number>>;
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
    readonly list: (targetId: string) => Promise<ReadonlyArray<StoredOperation>>;
    // Operations that are neither done nor rolled back: the ones a panel restart left in the middle.
    readonly open: () => Promise<ReadonlyArray<StoredOperation>>;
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
  const orgs = new Map<string, OrgRecord>();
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
      ofUser: async (userId) => [...members.values()].filter((m) => m.userId === userId),
    },
    // People live in Better Auth; the in-memory store has none.
    // ponytail: the in-memory store has no Better Auth users; tests supply byId when they need names.
    people: { byEmail: async () => undefined, byId: async () => undefined },
    apiTokens: {
      insert: async (record) => {
        apiTokens.set(record.id, record);
      },
      list: async () => [...apiTokens.values()],
      get: async (id) => apiTokens.get(id),
      byHash: async (tokenHash) => [...apiTokens.values()].find((t) => t.tokenHash === tokenHash),
      byIdempotencyKey: async (key) =>
        [...apiTokens.values()].find((t) => t.idempotencyKey === key),
      revoke: async (id, revokedAt) => {
        const token = apiTokens.get(id);
        if (token !== undefined) apiTokens.set(id, { ...token, revokedAt });
      },
    },
    orgs: {
      get: async (orgId) => orgs.get(orgId),
      put: async (org) => {
        orgs.set(org.id, org);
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
      subnetAllocs: async () =>
        [...environments.values()].flatMap((e) =>
          e.subnetAlloc === undefined ? [] : [e.subnetAlloc],
        ),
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
      list: async (serviceId) => [...domains.values()].filter((d) => d.serviceId === serviceId),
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
      list: async (envId) => [...databases.values()].filter((d) => d.envId === envId),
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
      list: async (databaseId) =>
        [...restores.values()].filter((record) => record.databaseId === databaseId),
    },
    vms: {
      put: async (vm) => {
        vms.set(vm.id, vm);
      },
      get: async (vmId) => vms.get(vmId),
      list: async () => [...vms.values()],
      // No await between the read and the write: in this process nothing can run in between.
      allocate: async (vm, pick) => {
        const all = [...vms.values()];
        const chosen = pick({
          blocks: all.flatMap((held) =>
            held.replicaBlock === undefined ? [] : [Number(held.replicaBlock)],
          ),
          addresses: all.flatMap((held) => (held.wgIp === undefined ? [] : [held.wgIp])),
        });
        if (chosen.ok)
          vms.set(vm.id, { ...vm, replicaBlock: chosen.replicaBlock, wgIp: chosen.wgIp });
        return chosen;
      },
      touch: async (vmId, at) => {
        const vm = vms.get(vmId);
        if (vm !== undefined) vms.set(vmId, { ...vm, lastSeenAt: at });
      },
      replicaBlocks: async () =>
        [...vms.values()].flatMap((vm) =>
          vm.replicaBlock === undefined ? [] : [Number(vm.replicaBlock)],
        ),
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
        const times = { ...operations.get(record.id)?.phaseTimes, ...record.phaseTimes };
        times[record.phase] ??= new Date().toISOString();
        operations.set(record.id, { ...record, phaseTimes: times });
      },
      get: async (operationId) => operations.get(operationId),
      list: async (targetId) => [...operations.values()].filter((o) => o.targetId === targetId),
      open: async () =>
        [...operations.values()].filter((o) => o.phase !== "done" && o.phase !== "rolled_back"),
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
