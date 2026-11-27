// Postgres-backed Store. Same interface as createInMemoryStore, so the handlers do not change.
// Queries run through the Effect Drizzle client in db/client.ts, on one runtime that owns the connection layer.
// Ids pass through unchanged. The schema types them as uuid, so an id that is not a UUID is refused by Postgres.
// A put writes the fields its record carries. Columns the record lacks stay NULL (see db/schema.ts), so no value is invented.
import { and, asc, desc, eq } from "drizzle-orm";
import { Effect, ManagedRuntime } from "effect";
import { ROLES, type Role } from "@/authz/policy";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import * as schema from "@/db/schema";
import { txtRecordFor } from "@/domains/custom";
import type { HealthCheck } from "@/projects/rules";
import type {
  EnvironmentRecord,
  MemberRecord,
  ProjectRecord,
  Scope,
  ServiceRecord,
  Store,
  VmRecord,
} from "@/rpc/store";
import { VM_ROLES, type VmRole } from "@/vms/registration";

type Db = Effect.Success<typeof makePanelDrizzle>;

// The store names the organization scope "org"; the schema names it "organization".
const dbScopeType = (scopeType: Scope["scopeType"]) =>
  scopeType === "org" ? ("organization" as const) : ("project" as const);
const storeScopeType = (scopeType: "organization" | "project"): Scope["scopeType"] =>
  scopeType === "organization" ? "org" : "project";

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
  };
};

export const createPostgresStore = (): Store => {
  // ponytail: one runtime per process; the pool closes at process exit. Add an explicit dispose when graceful shutdown needs it.
  const runtime = ManagedRuntime.make(PanelDbLive);
  const run = <A>(use: (db: Db) => Effect.Effect<A, unknown>): Promise<A> =>
    runtime.runPromise(Effect.flatMap(makePanelDrizzle, use));

  return {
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
      // The id belongs to one of the two tables, so both are asked; a delete that matches nothing is a no-op.
      remove: async (memberId) => {
        await run((db) => db.delete(schema.member).where(eq(schema.member.id, memberId)));
        await run((db) =>
          db.delete(schema.projectMember).where(eq(schema.projectMember.id, memberId)),
        );
      },
    },
    apiTokens: {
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
            })
            .onConflictDoNothing({ target: schema.apiToken.id }),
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
      // expectedTxt is not a column: it is rebuilt from the host and token, the same way domain.add builds it.
      byHost: async (host) => {
        const [row] = await run((db) =>
          db.select().from(schema.domain).where(eq(schema.domain.host, host)).limit(1),
        );
        if (row === undefined) return undefined;
        if (row.kind !== "custom") {
          throw new Error(
            `domain "${host}" has kind "${row.kind}"; the store reads only custom domains`,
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
        };
      },
    },
    vms: {
      // VmRecord carries no capabilities, so that column stays NULL until the VM registration path sets it.
      put: async (vm) => {
        const fields = {
          orgId: vm.orgId,
          name: vm.name,
          roles: vm.roles,
          state: vm.state,
          updatedAt: new Date(),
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
        }));
      },
    },
    operations: {
      // The operation id is the idempotency key: the engine persists every step under the same id, so a repeat updates the row.
      // The table stores a step count, not the step names; no read path uses the names yet.
      put: async (record) => {
        const fields = {
          phase: record.phase,
          step: record.completedSteps.length,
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
  };
};
