// Postgres-backed Store. Same interface as createInMemoryStore, so the handlers do not change.
// Queries run through the Effect Drizzle client in db/client.ts, on one runtime that owns the connection layer.
// Ids pass through unchanged. The schema types them as uuid, so an id that is not a UUID is refused by Postgres.
// A put writes the fields its record carries. Columns the record lacks stay NULL (see db/schema.ts), so no value is invented.
import { and, asc, desc, eq, inArray, isNotNull, notInArray } from "drizzle-orm";
import { Effect, ManagedRuntime } from "effect";
import type { DrainContext } from "evlog";
import { tenantOf } from "@/audit/tenant";
import { ROLES, type Role } from "@/authz/policy";
import type { RestorePhase } from "@/databases/restore";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import * as schema from "@/db/schema";
import type { DeployPhase, ForwardStep } from "@/deploy/operation";
import { txtRecordFor } from "@/domains/custom";
import type { HealthCheck } from "@/projects/rules";
import {
  releasePlatformColumns,
  releasePlatformFromRow,
  servicePlatformColumns,
  servicePlatformFromRow,
} from "@/rpc/pg-platform-store";
import type {
  ApiTokenRecord,
  DatabaseRecord,
  DomainRecord,
  EnvironmentRecord,
  MemberRecord,
  ProjectRecord,
  RestoreRecord,
  Scope,
  SecretRecord,
  ServiceRecord,
  StorageRecord,
  Store,
  StoredOperation,
  VmRecord,
} from "@/rpc/store";
import { secretBinding } from "@/rpc/store";
import { VM_ROLES, type VmRole } from "@/vms/registration";

type Db = Effect.Success<typeof makePanelDrizzle>;

// The store names the organization scope "org"; the schema names it "organization". Only secrets carry a service scope
// (secretScopeType); members, service rows and API tokens never do, so a service here is a bug and throws.
const dbScopeType = (scopeType: Scope["scopeType"]): "organization" | "project" => {
  if (scopeType === "service") throw new Error("only secrets can be scoped to a service");
  return scopeType === "org" ? "organization" : "project";
};
const secretScopeType = (scopeType: Scope["scopeType"]) =>
  scopeType === "org"
    ? ("organization" as const)
    : scopeType === "service"
      ? ("service" as const)
      : ("project" as const);
const storeScopeType = (scopeType: "organization" | "project" | "service"): Scope["scopeType"] =>
  scopeType === "organization" ? "org" : scopeType;

// The store record of an api_token row. The hash stays in the record for the authenticator; no handler returns it.
const tokenRecordOf = (row: typeof schema.apiToken.$inferSelect): ApiTokenRecord => ({
  id: row.id,
  name: row.name,
  scope: { scopeType: storeScopeType(row.scopeType), scopeId: row.scopeId },
  role: row.role,
  tokenHash: row.hash,
  expiresAt: row.expiresAt.toISOString(),
  ...(row.revokedAt === null ? {} : { revokedAt: row.revokedAt.toISOString() }),
  ...(row.ownerUserId === null ? {} : { ownerUserId: row.ownerUserId }),
});

// Organization members live in the Better Auth "member" table; project members live in "project_member" (ADR-036).
const isRole = (role: string): role is Role => (ROLES as ReadonlyArray<string>).includes(role);
const checkedRole = (memberId: string, role: string): Role => {
  if (!isRole(role)) {
    throw new Error(
      `member "${memberId}" has role "${role}", which no panel role grants. fix: give the member one of ${ROLES.join(", ")}.`,
    );
  }
  return role;
};
const toOrgMember = (row: typeof schema.member.$inferSelect): MemberRecord => ({
  id: row.id,
  userId: row.userId,
  scopeType: "org",
  scopeId: row.organizationId,
  role: checkedRole(row.id, row.role),
});
const toProjectMember = (row: typeof schema.projectMember.$inferSelect): MemberRecord => ({
  id: row.id,
  userId: row.userId,
  scopeType: "project",
  scopeId: row.projectId,
  role: checkedRole(row.id, row.role),
});

const toVm = (row: typeof schema.vm.$inferSelect): VmRecord => ({
  id: row.id,
  orgId: row.orgId,
  name: row.name,
  roles: row.roles as ReadonlyArray<string>,
  state: row.state,
  // Set only when the agent has reported a heartbeat (spec 002-web FR-033); nothing writes it yet.
  ...(row.lastSeenAt === null ? {} : { lastSeenAt: row.lastSeenAt.toISOString() }),
  ...(row.replicaBlock === null ? {} : { replicaBlock: row.replicaBlock }),
  ...(row.wgIp === null ? {} : { wgIp: row.wgIp }),
});

const toProject = (row: typeof schema.project.$inferSelect): ProjectRecord => ({
  id: row.id,
  orgId: row.orgId,
  name: row.name,
  slug: row.slug,
});

const toEnvironment = (row: typeof schema.environment.$inferSelect): EnvironmentRecord => ({
  id: row.id,
  projectId: row.projectId,
  name: row.name,
  kind: row.kind,
  ...(row.subnetAlloc === null ? {} : { subnetAlloc: row.subnetAlloc }),
});

// A row without an environment is a scope-only service: the config columns stay NULL and are not returned.
const isVmRole = (role: string): role is VmRole =>
  (VM_ROLES as ReadonlyArray<string>).includes(role);

// The two numbers are set only for resource class "custom"; a named class leaves both columns NULL.
// ServiceRecord has no size fields yet, so the service record type here adds them.
type SizedServiceRecord = ServiceRecord & {
  readonly cpuMillicores?: number;
  readonly memoryMb?: number;
};

const toService = (row: typeof schema.service.$inferSelect): SizedServiceRecord => {
  const scoped = {
    id: row.id,
    scope: { scopeType: storeScopeType(row.scopeType), scopeId: row.scopeId },
    ...(row.resourceClass === null ? {} : { resourceClass: row.resourceClass }),
    ...(row.cpuMillicores === null || row.memoryMb === null
      ? {}
      : { cpuMillicores: row.cpuMillicores, memoryMb: row.memoryMb }),
  };
  if (row.envId === null) return scoped;
  return {
    ...scoped,
    envId: row.envId,
    ...(row.name === null ? {} : { name: row.name }),
    ...(row.port === null ? {} : { port: row.port }),
    ...(row.replicas === null ? {} : { replicas: row.replicas }),
    exposed: row.exposed,
    ...(row.healthCheck === null ? {} : { healthCheck: row.healthCheck as HealthCheck }),
    ...servicePlatformFromRow(row),
  };
};

type Run = <A>(use: (db: Db) => Effect.Effect<A, unknown>) => Promise<A>;
type SecretRow = typeof schema.secret.$inferSelect;
type StorageRow = typeof schema.storageConnection.$inferSelect;
type DatabaseRow = typeof schema.managedDatabase.$inferSelect;
type RestoreRow = typeof schema.restoreJob.$inferSelect;

// The secret table has no deleted column, so a soft-deleted secret cannot be stored. put refuses it.
// ponytail: one data key version until key rotation exists, so every version is written with dek_version 1.
const DEK_VERSION = 1;

const secretsStore = (run: Run): Store["secrets"] => {
  const versionsOf = async (secretId: string, scope: Scope, name: string) => {
    const rows = await run((db) =>
      db
        .select()
        .from(schema.secretVersion)
        .where(eq(schema.secretVersion.secretId, secretId))
        .orderBy(asc(schema.secretVersion.version)),
    );
    return rows.map((row) => ({
      version: row.version,
      binding: secretBinding(scope, name),
      sealed: { ciphertext: row.ciphertext, nonce: row.nonce },
    }));
  };
  const findRow = (scope: Scope, name: string) =>
    run((db) =>
      db
        .select()
        .from(schema.secret)
        .where(
          and(
            eq(schema.secret.scopeType, secretScopeType(scope.scopeType)),
            eq(schema.secret.scopeId, scope.scopeId),
            eq(schema.secret.name, name),
          ),
        )
        .limit(1),
    );
  const toRecord = async (row: SecretRow): Promise<SecretRecord> => {
    if (row.scopeType === "environment")
      throw new Error(
        `secret "${row.name}" has scope "${row.scopeType}", which the panel does not read`,
      );
    const scope = { scopeType: storeScopeType(row.scopeType), scopeId: row.scopeId };
    return {
      ...scope,
      name: row.name,
      deleted: false,
      versions: await versionsOf(row.id, scope, row.name),
    };
  };
  return {
    get: async (scope, name) => {
      const [row] = await findRow(scope, name);
      return row === undefined ? undefined : toRecord(row);
    },
    list: async (scope) => {
      const rows = await run((db) =>
        db
          .select()
          .from(schema.secret)
          .where(
            and(
              eq(schema.secret.scopeType, secretScopeType(scope.scopeType)),
              eq(schema.secret.scopeId, scope.scopeId),
            ),
          ),
      );
      return Promise.all(rows.map(toRecord));
    },
    put: async (record) => {
      if (record.deleted)
        throw new Error(
          "secret soft delete cannot be stored: the secret table has no deleted column (db/schema.ts)",
        );
      const scope = { scopeType: record.scopeType, scopeId: record.scopeId };
      const secretId = await run((db) =>
        Effect.gen(function* () {
          const [existing] = yield* db
            .select({ id: schema.secret.id })
            .from(schema.secret)
            .where(
              and(
                eq(schema.secret.scopeType, secretScopeType(scope.scopeType)),
                eq(schema.secret.scopeId, scope.scopeId),
                eq(schema.secret.name, record.name),
              ),
            )
            .limit(1);
          if (existing !== undefined) return existing.id;
          const [created] = yield* db
            .insert(schema.secret)
            .values({
              scopeType: secretScopeType(scope.scopeType),
              scopeId: scope.scopeId,
              name: record.name,
            })
            .returning({ id: schema.secret.id });
          if (created === undefined) throw new Error(`secret "${record.name}" was not created`);
          return created.id;
        }),
      );
      // Versions are append-only: a version already stored is left as it is.
      for (const version of record.versions) {
        await run((db) =>
          db
            .insert(schema.secretVersion)
            .values({
              secretId,
              version: version.version,
              ciphertext: version.sealed.ciphertext,
              nonce: version.sealed.nonce,
              dekVersion: DEK_VERSION,
            })
            .onConflictDoNothing({
              target: [schema.secretVersion.secretId, schema.secretVersion.version],
            }),
        );
      }
    },
  };
};

const storageStore = (run: Run): Store["storage"] => {
  // The connection names its credential secret by name; the row keeps the secret's id.
  const credentialNameOf = async (credentialSecretId: string | null): Promise<string> => {
    if (credentialSecretId === null) return "";
    const [row] = await run((db) =>
      db
        .select({ name: schema.secret.name })
        .from(schema.secret)
        .where(eq(schema.secret.id, credentialSecretId))
        .limit(1),
    );
    return row?.name ?? "";
  };
  const toRecord = async (row: StorageRow): Promise<StorageRecord> => {
    const credentialSecretName = await credentialNameOf(row.credentialSecretId);
    const prefix = row.prefix;
    return {
      id: row.id,
      orgId: row.orgId,
      name: row.name,
      // ponytail: the row stores only the effective Object Lock value, so the declared one reads back as the same value.
      declared: {
        endpoint: row.endpoint,
        bucket: row.bucket,
        region: row.region,
        prefix,
        objectLock: row.objectLock,
        credentialSecretName,
        organizationRequiresObjectLock: false,
      },
      connection: {
        endpoint: row.endpoint,
        bucket: row.bucket,
        region: row.region,
        prefix,
        objectLock: row.objectLock,
        credentialSecretName,
        status: row.status === "validated" ? "validated" : "failed",
      },
      lastTested: row.lastValidatedAt?.toISOString() ?? null,
    };
  };
  return {
    put: async (record) => {
      const { credentialSecretName } = record.connection;
      let credentialSecretId: string | null = null;
      if (credentialSecretName !== "") {
        const [secret] = await run((db) =>
          db
            .select({ id: schema.secret.id })
            .from(schema.secret)
            .where(
              and(
                eq(schema.secret.scopeType, "organization"),
                eq(schema.secret.scopeId, record.orgId),
                eq(schema.secret.name, credentialSecretName),
              ),
            )
            .limit(1),
        );
        if (secret === undefined)
          throw new Error(
            `credential secret "${credentialSecretName}" does not exist in the organization`,
          );
        credentialSecretId = secret.id;
      }
      const fields = {
        orgId: record.orgId,
        name: record.name,
        endpoint: record.connection.endpoint,
        bucket: record.connection.bucket,
        region: record.connection.region,
        prefix: record.connection.prefix,
        credentialSecretId,
        objectLock: record.connection.objectLock,
        status: record.connection.status,
        lastValidatedAt: record.lastTested ? new Date(record.lastTested) : null,
        updatedAt: new Date(),
      };
      await run((db) =>
        db
          .insert(schema.storageConnection)
          .values({ id: record.id, ...fields })
          .onConflictDoUpdate({ target: schema.storageConnection.id, set: fields }),
      );
    },
    get: async (storageId) => {
      const [row] = await run((db) =>
        db
          .select()
          .from(schema.storageConnection)
          .where(eq(schema.storageConnection.id, storageId))
          .limit(1),
      );
      return row === undefined ? undefined : toRecord(row);
    },
    list: async (orgId) => {
      const rows = await run((db) =>
        db.select().from(schema.storageConnection).where(eq(schema.storageConnection.orgId, orgId)),
      );
      return Promise.all(rows.map(toRecord));
    },
    remove: async (storageId) => {
      await run((db) =>
        db.delete(schema.storageConnection).where(eq(schema.storageConnection.id, storageId)),
      );
    },
  };
};

const isErrorShape = (value: unknown): value is { readonly cause: string; readonly fix: string } =>
  typeof value === "object" &&
  value !== null &&
  "cause" in value &&
  typeof value.cause === "string" &&
  "fix" in value &&
  typeof value.fix === "string";

const DEPLOY_PHASES: ReadonlyArray<string> = [
  "pending",
  "scaling_new",
  "health_wait",
  "shifting_traffic",
  "done",
  "rolling_back",
  "rolled_back",
];
const isDeployPhase = (value: string): value is DeployPhase => DEPLOY_PHASES.includes(value);
const checkedDeployPhase = (value: string): DeployPhase => {
  if (!isDeployPhase(value)) throw new Error(`operation phase "${value}" is not a deploy phase`);
  return value;
};

const toDatabase = (row: DatabaseRow, consumers: ReadonlyArray<string> = []): DatabaseRecord => ({
  id: row.id,
  envId: row.envId,
  version: row.version,
  sizeClass: row.sizeClass,
  storageId: row.storageConnectionId,
  status: row.status,
  lastBackupAt: row.lastBackupAt?.toISOString() ?? null,
  walLagS: row.walLagSeconds,
  backup: { fullEvery: row.backupFullEvery, expireAfterDays: row.backupExpireDays },
  tunnel: row.tunnelEnabled,
  consumers: [...consumers],
});

// The consumers of several databases in one query (database_consumer, spec 002-web FR-027).
const withConsumers = async (
  run: Run,
  rows: ReadonlyArray<DatabaseRow>,
): Promise<Array<DatabaseRecord>> => {
  if (rows.length === 0) return [];
  const links = await run((db) =>
    db
      .select()
      .from(schema.databaseConsumer)
      .where(
        inArray(
          schema.databaseConsumer.databaseId,
          rows.map((row) => row.id),
        ),
      ),
  );
  return rows.map((row) =>
    toDatabase(
      row,
      links.filter((link) => link.databaseId === row.id).map((link) => link.serviceId),
    ),
  );
};

const toDomain = (row: typeof schema.domain.$inferSelect): DomainRecord => {
  if (row.kind !== "custom") {
    throw new Error(
      `domain "${row.host}" has kind "${row.kind}"; the store reads only custom domains`,
    );
  }
  const txt = txtRecordFor(row.host, row.verificationToken);
  return {
    id: row.id,
    serviceId: row.serviceId,
    host: row.host,
    kind: "custom",
    status: row.status,
    verificationToken: row.verificationToken,
    expectedTxt: `${txt.name} TXT ${txt.value}`,
    // Omitted until a certificate is issued (spec 002-web FR-024); the record carries no null placeholder.
    ...(row.certExpiresAt === null ? {} : { certExpiresAt: row.certExpiresAt.toISOString() }),
  };
};

const toOperation = (row: typeof schema.operation.$inferSelect): StoredOperation => {
  if (row.kind !== "deploy" && row.kind !== "rollback")
    throw new Error(
      `operation "${row.id}" has kind "${row.kind}", which the deploy store does not read`,
    );
  const error = isErrorShape(row.error) ? row.error : undefined;
  return {
    id: row.id,
    phase: checkedDeployPhase(row.phase),
    completedSteps: row.completedSteps as ReadonlyArray<ForwardStep>,
    kind: row.kind,
    targetId: row.targetId,
    ...(error === undefined ? {} : { error }),
  };
};

const databasesStore = (run: Run): Store["databases"] => ({
  // The row and its consumer links change in one transaction, so a database never keeps half of a new consumer list.
  put: async (record) => {
    const fields = {
      envId: record.envId,
      version: record.version,
      sizeClass: record.sizeClass,
      storageConnectionId: record.storageId,
      status: record.status,
      backupFullEvery: record.backup?.fullEvery ?? "daily",
      backupExpireDays: record.backup?.expireAfterDays ?? 14,
      tunnelEnabled: record.tunnel ?? false,
      updatedAt: new Date(),
    };
    await run((db) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .insert(schema.managedDatabase)
            .values({ id: record.id, ...fields })
            .onConflictDoUpdate({ target: schema.managedDatabase.id, set: fields });
          if (record.consumers === undefined) return;
          yield* tx
            .delete(schema.databaseConsumer)
            .where(eq(schema.databaseConsumer.databaseId, record.id));
          if (record.consumers.length === 0) return;
          yield* tx
            .insert(schema.databaseConsumer)
            .values(record.consumers.map((serviceId) => ({ databaseId: record.id, serviceId })));
        }),
      ),
    );
  },
  get: async (databaseId) => {
    const [row] = await run((db) =>
      db
        .select()
        .from(schema.managedDatabase)
        .where(eq(schema.managedDatabase.id, databaseId))
        .limit(1),
    );
    if (row === undefined) return undefined;
    const [record] = await withConsumers(run, [row]);
    return record;
  },
  usingStorage: async (storageId) => {
    const rows = await run((db) =>
      db
        .select()
        .from(schema.managedDatabase)
        .where(eq(schema.managedDatabase.storageConnectionId, storageId)),
    );
    return withConsumers(run, rows);
  },
  remove: async (databaseId) => {
    await run((db) =>
      db.delete(schema.managedDatabase).where(eq(schema.managedDatabase.id, databaseId)),
    );
  },
  list: async (envId) =>
    withConsumers(
      run,
      await run((db) =>
        db.select().from(schema.managedDatabase).where(eq(schema.managedDatabase.envId, envId)),
      ),
    ),
});

const restoresStore = (run: Run): Store["restores"] => ({
  put: async (record) => {
    const fields = {
      databaseId: record.databaseId,
      pointInTime: record.job.pointInTime,
      status: record.job.phase,
      instanceId: record.job.instanceId,
      completed: [...record.job.completed],
      updatedAt: new Date(),
    };
    await run((db) =>
      db
        .insert(schema.restoreJob)
        .values({ id: record.id, ...fields })
        .onConflictDoUpdate({ target: schema.restoreJob.id, set: fields }),
    );
  },
  get: async (restoreId) => {
    const [row] = await run((db) =>
      db.select().from(schema.restoreJob).where(eq(schema.restoreJob.id, restoreId)).limit(1),
    );
    if (row === undefined) return undefined;
    return toRestore(row);
  },
  open: async () => {
    const rows = await run((db) =>
      db
        .select()
        .from(schema.restoreJob)
        .where(notInArray(schema.restoreJob.status, ["switched", "discarded"])),
    );
    return rows.map(toRestore);
  },
  list: async (databaseId) =>
    (
      await run((db) =>
        db.select().from(schema.restoreJob).where(eq(schema.restoreJob.databaseId, databaseId)),
      )
    ).map(toRestore),
});

const toRestore = (row: RestoreRow): RestoreRecord => ({
  id: row.id,
  databaseId: row.databaseId,
  job: {
    id: row.id,
    instanceId: row.instanceId ?? row.id,
    pointInTime: row.pointInTime,
    phase: row.status,
    completed: row.completed as ReadonlyArray<RestorePhase>,
  },
});

export const createPostgresStore = (): Store => {
  // ponytail: one runtime per process; the pool closes at process exit. Add an explicit dispose when graceful shutdown needs it.
  const runtime = ManagedRuntime.make(PanelDbLive);
  const run = <A>(use: (db: Db) => Effect.Effect<A, unknown>): Promise<A> =>
    runtime.runPromise(Effect.flatMap(makePanelDrizzle, use));

  return {
    secrets: secretsStore(run),
    storage: storageStore(run),
    databases: databasesStore(run),
    restores: restoresStore(run),
    members: {
      put: async (member) => {
        if (member.scopeType === "project") {
          // (project_id, user_id) is unique: a second member row for the same user and project is refused by Postgres.
          const fields = { projectId: member.scopeId, userId: member.userId, role: member.role };
          await run((db) =>
            db
              .insert(schema.projectMember)
              .values({ id: member.id, ...fields })
              .onConflictDoUpdate({
                target: schema.projectMember.id,
                set: { ...fields, updatedAt: new Date() },
              }),
          );
          return;
        }
        const fields = {
          organizationId: member.scopeId,
          userId: member.userId,
          role: member.role,
        };
        await run((db) =>
          db
            .insert(schema.member)
            .values({ id: member.id, ...fields, createdAt: new Date() })
            .onConflictDoUpdate({ target: schema.member.id, set: fields }),
        );
      },
      list: async (scope) => {
        if (scope.scopeType === "project") {
          const rows = await run((db) =>
            db
              .select()
              .from(schema.projectMember)
              .where(eq(schema.projectMember.projectId, scope.scopeId)),
          );
          return rows.map(toProjectMember);
        }
        const rows = await run((db) =>
          db.select().from(schema.member).where(eq(schema.member.organizationId, scope.scopeId)),
        );
        return rows.map(toOrgMember);
      },
      find: async (scope, userId) => {
        if (scope.scopeType === "project") {
          const [row] = await run((db) =>
            db
              .select()
              .from(schema.projectMember)
              .where(
                and(
                  eq(schema.projectMember.projectId, scope.scopeId),
                  eq(schema.projectMember.userId, userId),
                ),
              )
              .limit(1),
          );
          return row === undefined ? undefined : toProjectMember(row);
        }
        const [row] = await run((db) =>
          db
            .select()
            .from(schema.member)
            .where(
              and(
                eq(schema.member.organizationId, scope.scopeId),
                eq(schema.member.userId, userId),
              ),
            )
            .limit(1),
        );
        return row === undefined ? undefined : toOrgMember(row);
      },
      ofUser: async (userId) => {
        const orgRows = await run((db) =>
          db.select().from(schema.member).where(eq(schema.member.userId, userId)),
        );
        const projectRows = await run((db) =>
          db.select().from(schema.projectMember).where(eq(schema.projectMember.userId, userId)),
        );
        return [...orgRows.map(toOrgMember), ...projectRows.map(toProjectMember)];
      },
      // The id belongs to one of the two tables, so both are asked; a delete that matches nothing is a no-op.
      remove: async (memberId) => {
        await run((db) => db.delete(schema.member).where(eq(schema.member.id, memberId)));
        await run((db) =>
          db.delete(schema.projectMember).where(eq(schema.projectMember.id, memberId)),
        );
      },
    },
    people: {
      byEmail: async (email) => {
        const [row] = await run((db) =>
          db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1),
        );
        return row === undefined ? undefined : { id: row.id, name: row.name, email: row.email };
      },
      byId: async (userId) => {
        const [row] = await run((db) =>
          db.select().from(schema.user).where(eq(schema.user.id, userId)).limit(1),
        );
        return row === undefined ? undefined : { id: row.id, name: row.name, email: row.email };
      },
    },
    apiTokens: {
      // Revoked tokens are listed too (shown as inactive, FR-030); the hash never leaves the store.
      list: async () => (await run((db) => db.select().from(schema.apiToken))).map(tokenRecordOf),
      get: async (id) => {
        const [row] = await run((db) =>
          db.select().from(schema.apiToken).where(eq(schema.apiToken.id, id)).limit(1),
        );
        return row === undefined ? undefined : tokenRecordOf(row);
      },
      byHash: async (tokenHash) => {
        const [row] = await run((db) =>
          db.select().from(schema.apiToken).where(eq(schema.apiToken.hash, tokenHash)).limit(1),
        );
        return row === undefined ? undefined : tokenRecordOf(row);
      },
      revoke: async (id, revokedAt) => {
        await run((db) =>
          db
            .update(schema.apiToken)
            .set({ revokedAt: new Date(revokedAt) })
            .where(eq(schema.apiToken.id, id)),
        );
      },
      // Only the hash is written; the plain token never reaches the store.
      insert: async (record) => {
        await run((db) =>
          db
            .insert(schema.apiToken)
            .values({
              id: record.id,
              name: record.name,
              hash: record.tokenHash,
              scopeType: dbScopeType(record.scope.scopeType),
              scopeId: record.scope.scopeId,
              role: record.role,
              expiresAt: new Date(record.expiresAt),
              ownerUserId: record.ownerUserId ?? null,
            })
            .onConflictDoNothing({ target: schema.apiToken.id }),
        );
      },
    },
    orgs: {
      get: async (orgId) => {
        const [row] = await run((db) =>
          db
            .select({
              id: schema.organization.id,
              name: schema.organization.name,
              slug: schema.organization.slug,
            })
            .from(schema.organization)
            .where(eq(schema.organization.id, orgId))
            .limit(1),
        );
        return row;
      },
      put: async (org) => {
        await run((db) =>
          db
            .insert(schema.organization)
            .values({ id: org.id, name: org.name, slug: org.slug })
            .onConflictDoUpdate({
              target: schema.organization.id,
              set: { name: org.name, slug: org.slug, updatedAt: new Date() },
            }),
        );
      },
    },
    projects: {
      put: async (project) => {
        const fields = {
          orgId: project.orgId,
          name: project.name,
          slug: project.slug,
          updatedAt: new Date(),
        };
        await run((db) =>
          db
            .insert(schema.project)
            .values({ id: project.id, ...fields })
            .onConflictDoUpdate({ target: schema.project.id, set: fields }),
        );
      },
      get: async (projectId) => {
        const [row] = await run((db) =>
          db.select().from(schema.project).where(eq(schema.project.id, projectId)).limit(1),
        );
        return row === undefined ? undefined : toProject(row);
      },
      list: async (orgId) =>
        (
          await run((db) => db.select().from(schema.project).where(eq(schema.project.orgId, orgId)))
        ).map(toProject),
    },
    environments: {
      put: async (environment) => {
        const fields = {
          projectId: environment.projectId,
          name: environment.name,
          kind: environment.kind,
          updatedAt: new Date(),
          // A put without a pair index keeps the stored one (environment.create assigns it once).
          ...(environment.subnetAlloc === undefined
            ? {}
            : { subnetAlloc: environment.subnetAlloc }),
        };
        await run((db) =>
          db
            .insert(schema.environment)
            .values({ id: environment.id, ...fields })
            .onConflictDoUpdate({ target: schema.environment.id, set: fields }),
        );
      },
      get: async (environmentId) => {
        const [row] = await run((db) =>
          db
            .select()
            .from(schema.environment)
            .where(eq(schema.environment.id, environmentId))
            .limit(1),
        );
        return row === undefined ? undefined : toEnvironment(row);
      },
      list: async (projectId) =>
        (
          await run((db) =>
            db.select().from(schema.environment).where(eq(schema.environment.projectId, projectId)),
          )
        ).map(toEnvironment),
      subnetAllocs: async () =>
        (
          await run((db) =>
            db
              .select({ subnetAlloc: schema.environment.subnetAlloc })
              .from(schema.environment)
              .where(isNotNull(schema.environment.subnetAlloc)),
          )
        ).flatMap((row) => (row.subnetAlloc === null ? [] : [row.subnetAlloc])),
    },
    services: {
      // The scope is always written. The config fields are written when the record carries them (service.create); a scope-only record leaves them NULL.
      put: async (service: SizedServiceRecord) => {
        const fields = {
          scopeType: dbScopeType(service.scope.scopeType),
          scopeId: service.scope.scopeId,
          envId: service.envId ?? null,
          name: service.name ?? null,
          port: service.port ?? null,
          replicas: service.replicas ?? null,
          exposed: service.exposed ?? false,
          healthCheck: service.healthCheck ?? null,
          resourceClass: service.resourceClass ?? null,
          cpuMillicores: service.cpuMillicores ?? null,
          memoryMb: service.memoryMb ?? null,
          ...servicePlatformColumns(service),
          updatedAt: new Date(),
        };
        await run((db) =>
          db
            .insert(schema.service)
            .values({ id: service.id, ...fields })
            .onConflictDoUpdate({ target: schema.service.id, set: fields }),
        );
      },
      get: async (serviceId) => {
        const [row] = await run((db) =>
          db.select().from(schema.service).where(eq(schema.service.id, serviceId)).limit(1),
        );
        return row === undefined ? undefined : toService(row);
      },
      list: async (envId) =>
        (
          await run((db) => db.select().from(schema.service).where(eq(schema.service.envId, envId)))
        ).map(toService),
    },
    registrationTokens: {
      // Only the SHA-256 hash is written (vms/registration.ts); the plain token never reaches the database.
      insert: async (record) => {
        await run((db) =>
          db.insert(schema.registrationToken).values({
            orgId: record.orgId,
            roles: [...record.roles],
            hash: record.tokenHash,
            expiresAt: new Date(record.expiresAt),
            usedAt: record.usedAt === null ? null : new Date(record.usedAt),
          }),
        );
      },
      list: async () =>
        (await run((db) => db.select().from(schema.registrationToken))).map((row) => ({
          orgId: row.orgId,
          roles: row.roles.filter(isVmRole),
          tokenHash: row.hash,
          expiresAt: row.expiresAt.getTime(),
          usedAt: row.usedAt === null ? null : row.usedAt.getTime(),
        })),
    },
    domains: {
      insert: async (record) => {
        await run((db) =>
          db
            .insert(schema.domain)
            .values({
              id: record.id,
              serviceId: record.serviceId,
              host: record.host,
              kind: record.kind,
              verificationToken: record.verificationToken,
              status: record.status,
            })
            .onConflictDoNothing({ target: schema.domain.id }),
        );
      },
      update: async (record) => {
        await run((db) =>
          db
            .update(schema.domain)
            .set({
              status: record.status,
              ...(record.status === "verified" ? { verifiedAt: new Date() } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.domain.id, record.id)),
        );
      },
      remove: async (domainId) => {
        await run((db) => db.delete(schema.domain).where(eq(schema.domain.id, domainId)));
      },
      // expectedTxt is not a column: it is rebuilt from the host and token, the same way domain.add builds it.
      byHost: async (host) => {
        const [row] = await run((db) =>
          db.select().from(schema.domain).where(eq(schema.domain.host, host)).limit(1),
        );
        return row === undefined ? undefined : toDomain(row);
      },
      // Custom domains only: the auto subdomain is derived, not stored as a record the panel edits.
      list: async (serviceId) =>
        (
          await run((db) =>
            db.select().from(schema.domain).where(eq(schema.domain.serviceId, serviceId)),
          )
        )
          .filter((row) => row.kind === "custom")
          .map(toDomain),
    },
    vms: {
      put: async (vm) => {
        const fields = {
          orgId: vm.orgId,
          name: vm.name,
          roles: vm.roles,
          state: vm.state,
          updatedAt: new Date(),
          // A put without lastSeenAt keeps the stored value; with it, the agent's contact time is recorded.
          ...(vm.lastSeenAt === undefined
            ? {}
            : { lastSeenAt: vm.lastSeenAt === null ? null : new Date(vm.lastSeenAt) }),
          // A put without capabilities keeps the stored facts; the boot report writes them (agent/boot-report.ts).
          ...(vm.capabilities === undefined ? {} : { capabilities: vm.capabilities }),
          // A put without a replica block keeps the stored one (registration assigns it once).
          ...(vm.replicaBlock === undefined ? {} : { replicaBlock: vm.replicaBlock }),
          // A put without a WireGuard address keeps the stored one (registration assigns it once).
          ...(vm.wgIp === undefined ? {} : { wgIp: vm.wgIp }),
        };
        await run((db) =>
          db
            .insert(schema.vm)
            .values({ id: vm.id, ...fields })
            .onConflictDoUpdate({ target: schema.vm.id, set: fields }),
        );
      },
      get: async (vmId) => {
        const [row] = await run((db) =>
          db.select().from(schema.vm).where(eq(schema.vm.id, vmId)).limit(1),
        );
        return row === undefined ? undefined : toVm(row);
      },
      list: async () => (await run((db) => db.select().from(schema.vm))).map(toVm),
      replicaBlocks: async () =>
        (
          await run((db) =>
            db
              .select({ replicaBlock: schema.vm.replicaBlock })
              .from(schema.vm)
              .where(isNotNull(schema.vm.replicaBlock)),
          )
        ).flatMap((row) => (row.replicaBlock === null ? [] : [Number(row.replicaBlock)])),
    },
    replicas: {
      // ReplicaRef carries id and vm id only; release, IP and status stay NULL until the replica create path sets them.
      put: async (replica) => {
        const fields = { vmId: replica.vmId, updatedAt: new Date() };
        await run((db) =>
          db
            .insert(schema.replica)
            .values({ id: replica.id, ...fields })
            .onConflictDoUpdate({ target: schema.replica.id, set: fields }),
        );
      },
      list: async () =>
        (
          await run((db) =>
            db.select({ id: schema.replica.id, vmId: schema.replica.vmId }).from(schema.replica),
          )
        ).map((row) => ({ id: row.id, vmId: row.vmId })),
    },
    releases: {
      // ReleaseRecord carries no secret versions or config snapshot, so those columns stay NULL.
      put: async (release) => {
        const fields = {
          serviceId: release.serviceId,
          number: release.number,
          imageDigest: release.imageDigest,
          status: release.status,
          ...releasePlatformColumns(release),
          updatedAt: new Date(),
        };
        await run((db) =>
          db
            .insert(schema.release)
            .values({ id: release.id, ...fields })
            .onConflictDoUpdate({ target: schema.release.id, set: fields }),
        );
      },
      list: async (serviceId) => {
        const rows = await run((db) =>
          db
            .select()
            .from(schema.release)
            .where(eq(schema.release.serviceId, serviceId))
            .orderBy(asc(schema.release.number)),
        );
        return rows.map((row) => ({
          id: row.id,
          serviceId: row.serviceId,
          number: row.number,
          imageDigest: row.imageDigest,
          status: row.status,
          ...releasePlatformFromRow(row),
        }));
      },
    },
    operations: {
      get: async (operationId) => {
        const [row] = await run((db) =>
          db.select().from(schema.operation).where(eq(schema.operation.id, operationId)).limit(1),
        );
        return row === undefined ? undefined : toOperation(row);
      },
      // Deploy and rollback only: the other kinds are not read by this store yet.
      list: async (targetId) =>
        (
          await run((db) =>
            db.select().from(schema.operation).where(eq(schema.operation.targetId, targetId)),
          )
        )
          .filter((row) => row.kind === "deploy" || row.kind === "rollback")
          .map(toOperation),
      open: async () =>
        (
          await run((db) =>
            db
              .select()
              .from(schema.operation)
              .where(notInArray(schema.operation.phase, ["done", "rolled_back"])),
          )
        )
          .filter((row) => row.kind === "deploy" || row.kind === "rollback")
          .map(toOperation),
      // The operation id is the idempotency key: the engine persists every step under the same id, so a repeat updates the row.
      put: async (record) => {
        const fields = {
          phase: record.phase,
          step: record.completedSteps.length,
          completedSteps: [...record.completedSteps],
          error: record.error ?? null,
          updatedAt: new Date(),
        };
        await run((db) =>
          db
            .insert(schema.operation)
            .values({
              id: record.id,
              kind: record.kind,
              targetId: record.targetId,
              idempotencyKey: record.id,
              ...fields,
            })
            .onConflictDoUpdate({ target: schema.operation.idempotencyKey, set: fields }),
        );
      },
    },
    audit: {
      // Insert only: the store never updates or deletes an audit row (FR-074).
      // ponytail: prev_hash is the id of the newest row, taken by timestamp; the drain is sequential, so one writer. Carry the drain's prevHash in the record when a second writer exists.
      append: async (event) => {
        await run((db) =>
          Effect.gen(function* () {
            const [head] = yield* db
              .select({ id: schema.auditEvent.id })
              .from(schema.auditEvent)
              .orderBy(desc(schema.auditEvent.at))
              .limit(1);
            yield* db
              .insert(schema.auditEvent)
              .values({
                id: event.id,
                actor: event.actor,
                action: event.action,
                target: event.target,
                result: event.result,
                at: new Date(event.at),
                prevHash: head?.id ?? "",
              })
              .onConflictDoNothing({ target: schema.auditEvent.id });
          }),
        );
      },
      list: async () => {
        const rows = await run((db) =>
          db.select().from(schema.auditEvent).orderBy(asc(schema.auditEvent.at)),
        );
        return rows.map((row) => ({
          id: row.id,
          actor: row.actor,
          action: row.action,
          target: row.target,
          result: row.result,
          at: row.at.toISOString(),
        }));
      },
    },
    // The hash chain (audit_chain). Insert only. A record whose hash is already stored is left as it is, so a retried write
    // of the same record does not duplicate it.
    auditChain: {
      append: async (ctx) => {
        const audit = ctx.event.audit;
        const hash = audit?.hash;
        if (audit === undefined || hash === undefined)
          throw new Error("audit record has no hash, so the chain cannot store it");
        const prevHash = audit.prevHash ?? null;
        await run((db) =>
          db
            .insert(schema.auditChain)
            .values({
              tenant: tenantOf(ctx),
              hash,
              prevHash,
              record: JSON.stringify(ctx),
            })
            .onConflictDoNothing({ target: schema.auditChain.hash }),
        );
      },
      list: async () => {
        const rows = await run((db) =>
          db
            .select({ record: schema.auditChain.record })
            .from(schema.auditChain)
            .orderBy(asc(schema.auditChain.seq)),
        );
        return rows.map((row): DrainContext => JSON.parse(row.record));
      },
      heads: async () => {
        // ponytail: reads every row to keep the newest hash per organization. Use DISTINCT ON (tenant) when the trail grows.
        const rows = await run((db) =>
          db
            .select({ tenant: schema.auditChain.tenant, hash: schema.auditChain.hash })
            .from(schema.auditChain)
            .orderBy(asc(schema.auditChain.seq)),
        );
        const newest = new Map<string, string>();
        for (const row of rows) newest.set(row.tenant, row.hash);
        return newest;
      },
    },
  };
};
