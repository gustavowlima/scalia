import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Store } from "@/rpc/store";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("postgres store", () => {
  let sql: Bun.SQL;
  let store: Store;

  beforeAll(() => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
  });

  afterAll(async () => {
    await sql.close();
  });

  // Each test seeds fresh ids, so runs do not collide on unique columns.
  const seedProject = async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const [org] = await sql`insert into organization (id, name, slug)
      values (gen_random_uuid(), 'Test org', ${`org-${suffix}`}) returning id`;
    const [project] = await sql`insert into project (id, org_id, name, slug)
      values (gen_random_uuid(), ${org.id}, 'Test project', ${`prj-${suffix}`}) returning id`;
    const [env] = await sql`insert into environment (id, project_id, name, kind)
      values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
    const [service] = await sql`insert into service
      (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
      values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'web', 8080, '{}'::jsonb, 'small', 1, false) returning id`;
    return {
      orgId: org.id as string,
      projectId: project.id as string,
      serviceId: service.id as string,
    };
  };

  const seedUser = async () => {
    const suffix = crypto.randomUUID();
    // The Better Auth user shape has no oidc_subject; created_at and updated_at are required and have no default.
    const [user] = await sql`insert into "user" (id, email, name, created_at, updated_at)
      values (gen_random_uuid(), ${`${suffix}@example.test`}, 'Test user', now(), now()) returning id`;
    return user.id as string;
  };

  const countRows = async (
    table:
      | "member"
      | "project_member"
      | "api_token"
      | "service"
      | "vm"
      | "replica"
      | "release"
      | "domain"
      | "operation"
      | "audit_event",
    column: string,
    value: string,
  ) => {
    const rows = await sql.unsafe(`select count(*)::int as n from ${table} where ${column} = $1`, [
      value,
    ]);
    return Number(rows[0]?.n);
  };

  test("a project member is written and read back, and a repeat write keeps one row", async () => {
    const userId = await seedUser();
    const { projectId } = await seedProject();
    const memberId = crypto.randomUUID();
    const member = {
      id: memberId,
      userId,
      scopeType: "project",
      scopeId: projectId,
      role: "deployer",
    } as const;

    await store.members.put(member);
    await store.members.put(member);

    const scope = { scopeType: "project", scopeId: projectId } as const;
    expect(await store.members.list(scope)).toEqual([member]);
    expect(await store.members.find(scope, userId)).toEqual(member);
    expect(await countRows("project_member", "id", memberId)).toBe(1);
  });

  test("a second project member row for the same user and project is refused", async () => {
    const userId = await seedUser();
    const { projectId } = await seedProject();
    const scope = { scopeType: "project", scopeId: projectId } as const;
    await store.members.put({ id: crypto.randomUUID(), userId, ...scope, role: "viewer" });

    await expect(
      store.members.put({ id: crypto.randomUUID(), userId, ...scope, role: "admin" }),
    ).rejects.toThrow();

    expect((await store.members.list(scope)).filter((m) => m.userId === userId)).toHaveLength(1);
  });

  test("an organization member is stored in the identity member table and read back as org", async () => {
    const userId = await seedUser();
    // member.organization_id references organization, so the org must exist.
    const { orgId } = await seedProject();
    const member = {
      id: crypto.randomUUID(),
      userId,
      scopeType: "org",
      scopeId: orgId,
      role: "owner",
    } as const;

    await store.members.put(member);

    expect(await store.members.list({ scopeType: "org", scopeId: orgId })).toEqual([member]);
    // The identity member table has no scope columns: the organization is organization_id.
    const [row] = await sql`select organization_id from member where id = ${member.id}`;
    expect(row.organization_id).toBe(orgId);
    expect(await countRows("project_member", "id", member.id)).toBe(0);
  });

  test("an API token is stored by hash only, and a repeat insert keeps one row", async () => {
    const { projectId } = await seedProject();
    const id = crypto.randomUUID();
    const tokenHash = `sha256:${crypto.randomUUID()}`;
    const record = {
      id,
      name: "ci",
      scope: { scopeType: "project", scopeId: projectId },
      role: "deployer",
      tokenHash,
      expiresAt: "2030-01-31T00:00:00.000Z",
    } as const;

    await store.apiTokens.insert(record);
    await store.apiTokens.insert(record);

    const [row] = await sql`select hash, scope_type, role from api_token where id = ${id}`;
    expect(row.hash).toBe(tokenHash);
    expect(row.scope_type).toBe("project");
    expect(row.role).toBe("deployer");
    expect(await countRows("api_token", "id", id)).toBe(1);
  });

  // Bug api-token-idempotency: the create request's key is recorded and found again; the column refuses a second token with it.
  test("an API token's idempotency key is recorded, found again, and not reused", async () => {
    const { projectId } = await seedProject();
    const key = `key-${crypto.randomUUID()}`;
    const record = {
      id: crypto.randomUUID(),
      name: "ci",
      scope: { scopeType: "project", scopeId: projectId },
      role: "deployer",
      tokenHash: `sha256:${crypto.randomUUID()}`,
      expiresAt: "2030-01-31T00:00:00.000Z",
      idempotencyKey: key,
    } as const;
    await store.apiTokens.insert(record);
    expect((await store.apiTokens.byIdempotencyKey(key))?.id).toBe(record.id);
    expect(
      store.apiTokens.insert({
        ...record,
        id: crypto.randomUUID(),
        tokenHash: `sha256:${crypto.randomUUID()}`,
      }),
    ).rejects.toThrow();
    expect(await store.apiTokens.byIdempotencyKey(`key-${crypto.randomUUID()}`)).toBeUndefined();
  });

  test("a domain is written and read back with its expected TXT record", async () => {
    const { serviceId } = await seedProject();
    const id = crypto.randomUUID();
    const host = `app-${id.slice(0, 8)}.example.test`;
    const verificationToken = "tok-test-value";
    const record = {
      id,
      serviceId,
      host,
      kind: "custom",
      status: "pending_verification",
      verificationToken,
      expectedTxt: `_scalia-verify.${host} TXT scalia-verify=${verificationToken}`,
    } as const;

    await store.domains.insert(record);
    await store.domains.insert(record);

    expect(await store.domains.byHost(host)).toEqual(record);
    expect(await countRows("domain", "id", id)).toBe(1);
  });

  test("an operation with the same idempotency key is updated, not inserted twice", async () => {
    const id = crypto.randomUUID();
    const targetId = crypto.randomUUID();
    const base = { id, kind: "deploy", targetId } as const;

    await store.operations.put({ ...base, phase: "pending", completedSteps: [] });
    await store.operations.put({ ...base, phase: "scaling_new", completedSteps: ["scaleNew"] });

    const rows = await sql`select phase, step, idempotency_key from operation where id = ${id}`;
    expect(rows.length).toBe(1);
    expect(rows[0].phase).toBe("scaling_new");
    expect(rows[0].step).toBe(1);
    expect(rows[0].idempotency_key).toBe(id);
  });

  // Ids come from Bun.randomUUIDv7(), the same generator the handlers use.
  const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  test("a service is written with its scope and read back, for a project and for an organization", async () => {
    const { projectId, orgId } = await seedProject();
    const projectService = {
      id: Bun.randomUUIDv7(),
      scope: { scopeType: "project", scopeId: projectId },
    } as const;
    const orgService = {
      id: Bun.randomUUIDv7(),
      scope: { scopeType: "org", scopeId: orgId },
    } as const;

    await store.services.put(projectService);
    await store.services.put(orgService);
    await store.services.put(orgService);

    expect(projectService.id).toMatch(uuidV7);
    expect(await store.services.get(projectService.id)).toEqual(projectService);
    expect(await store.services.get(orgService.id)).toEqual(orgService);
    const [row] =
      await sql`select scope_type, env_id, name from service where id = ${orgService.id}`;
    expect(row.scope_type).toBe("organization");
    expect(row.env_id).toBeNull();
    expect(row.name).toBeNull();
    expect(await countRows("service", "id", orgService.id)).toBe(1);
  });

  test("a VM is written and read back, with no capabilities stored", async () => {
    const { orgId } = await seedProject();
    const vm = {
      id: Bun.randomUUIDv7(),
      orgId,
      name: "worker-1",
      roles: ["worker"],
      state: "ready",
    } as const;

    await store.vms.put(vm);
    await store.vms.put({ ...vm, state: "cordoned" });

    expect(await store.vms.get(vm.id)).toEqual({ ...vm, state: "cordoned" });
    expect((await store.vms.list()).map((row) => row.id)).toContain(vm.id);
    const [row] = await sql`select capabilities from vm where id = ${vm.id}`;
    expect(row.capabilities).toBeNull();
    expect(await countRows("vm", "id", vm.id)).toBe(1);
  });

  // Bug contact-overwrites-ready: the contact writes last_seen_at alone, so it never carries a state over another write.
  test("touching a VM writes only its last contact", async () => {
    const { orgId } = await seedProject();
    const vm = {
      id: Bun.randomUUIDv7(),
      orgId,
      name: "w",
      roles: ["worker"],
      state: "registering",
    } as const;
    await store.vms.put(vm);
    await store.vms.put({ ...vm, state: "ready" });
    await store.vms.touch(vm.id, "2026-11-29T12:00:00.000Z");
    const read = await store.vms.get(vm.id);
    expect(read?.state).toBe("ready");
    expect(read?.lastSeenAt).toBe("2026-11-29T12:00:00.000Z");
    await store.vms.touch(Bun.randomUUIDv7(), "2026-11-29T12:00:00.000Z");
  });

  // Bug vm-address-race: two allocations at once read the held blocks and addresses one after the other (advisory lock), so
  // the "next free" pick of each sees the other's insert.
  test("two allocations at once get different blocks and addresses", async () => {
    const { orgId } = await seedProject();
    const next = (held: ReadonlyArray<number>) => Math.max(1_000_000, ...held) + 1;
    const allocate = (name: string) =>
      store.vms.allocate(
        { id: Bun.randomUUIDv7(), orgId, name, roles: ["worker"], state: "registering" },
        (held) => {
          const block = next(held.blocks);
          return {
            ok: true,
            replicaBlock: String(block),
            wgIp: `10.250.${Math.floor(block / 250) % 250}.${block % 250}`,
          };
        },
      );
    const [a, b] = await Promise.all([allocate("a"), allocate("b")]);
    if (!a.ok || !b.ok) throw new Error("allocation refused");
    expect(a.replicaBlock).not.toBe(b.replicaBlock);
    expect(a.wgIp).not.toBe(b.wgIp);
  });

  test("a replica is written and read back by its VM", async () => {
    const { orgId } = await seedProject();
    const vmId = Bun.randomUUIDv7();
    await store.vms.put({ id: vmId, orgId, name: "worker-2", roles: [], state: "ready" });
    const replica = { id: Bun.randomUUIDv7(), vmId } as const;

    await store.replicas.put(replica);
    await store.replicas.put(replica);

    expect((await store.replicas.list()).filter((row) => row.id === replica.id)).toEqual([replica]);
    expect(await countRows("replica", "id", replica.id)).toBe(1);
  });

  test("a release is written and read back, with no secret versions or config snapshot stored", async () => {
    const { serviceId } = await seedProject();
    const release = {
      id: Bun.randomUUIDv7(),
      serviceId,
      number: 1,
      imageDigest: "sha256:0123456789abcdef",
      status: "pending",
    } as const;

    await store.releases.put(release);
    await store.releases.put({ ...release, status: "live" });

    expect(await store.releases.list(serviceId)).toEqual([{ ...release, status: "live" }]);
    const [row] =
      await sql`select secret_versions, config_snapshot from release where id = ${release.id}`;
    expect(row.secret_versions).toBeNull();
    expect(row.config_snapshot).toBeNull();
    expect(await countRows("release", "id", release.id)).toBe(1);
  });

  test("a registration token is stored with its roles and hash only, and read back", async () => {
    const { orgId } = await seedProject();
    const tokenHash = `sha256:${crypto.randomUUID()}`;
    const record = {
      orgId,
      roles: ["worker", "edge"] as const,
      tokenHash,
      expiresAt: Date.parse("2030-01-31T00:00:00.000Z"),
      usedAt: null,
    };

    await store.registrationTokens.insert({ ...record, roles: [...record.roles] });

    const found = (await store.registrationTokens.list()).find((r) => r.tokenHash === tokenHash);
    expect(found?.roles).toEqual(["worker", "edge"]);
    expect(found?.orgId).toBe(orgId);
    expect(found?.usedAt).toBeNull();
    const [row] = await sql`select hash, roles from registration_token where hash = ${tokenHash}`;
    expect(row.hash).toBe(tokenHash);
    expect(row.roles).toEqual(["worker", "edge"]);
  });

  // spec vm-reenroll: a token bound to a VM keeps the VM id through the store.
  test("a registration token bound to a VM is read back with its VM id", async () => {
    const { orgId } = await seedProject();
    const [vm] = await sql`insert into vm (id, org_id, name, roles, state)
      values (gen_random_uuid(), ${orgId}, ${`re-${crypto.randomUUID().slice(0, 8)}`}, '["worker"]'::jsonb, 'ready') returning id`;
    const tokenHash = `sha256:${crypto.randomUUID()}`;
    await store.registrationTokens.insert({
      orgId,
      roles: ["worker"],
      tokenHash,
      expiresAt: Date.parse("2030-01-31T00:00:00.000Z"),
      usedAt: null,
      vmId: vm.id,
    });
    const found = (await store.registrationTokens.list()).find((r) => r.tokenHash === tokenHash);
    expect(found?.vmId).toBe(vm.id);
  });

  test("a service keeps its resource class", async () => {
    const { projectId } = await seedProject();
    const serviceId = crypto.randomUUID();
    await store.services.put({
      id: serviceId,
      scope: { scopeType: "project", scopeId: projectId },
      resourceClass: "default",
    });
    const read = await store.services.get(serviceId);
    expect(read?.resourceClass).toBe("default");
  });

  // The record is built as a variable: ServiceRecord does not declare the size fields yet, and a literal would fail the excess-property check.
  test("a custom service keeps its class and both numbers, and a named class leaves them NULL", async () => {
    const { projectId, serviceId: seededId } = await seedProject();
    const [seeded] = await sql`select env_id from service where id = ${seededId}`;
    const envId = seeded.env_id as string;
    const healthCheck = { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 };
    const scope = { scopeType: "project", scopeId: projectId } as const;
    const customId = crypto.randomUUID();
    const custom = {
      id: customId,
      scope,
      envId,
      name: "custom-api",
      port: 8080,
      replicas: 1,
      exposed: false,
      healthCheck,
      resourceClass: "custom",
      cpuMillicores: 750,
      memoryMb: 640,
    };
    const namedId = crypto.randomUUID();
    const named = {
      id: namedId,
      scope,
      envId,
      name: "named-api",
      port: 8081,
      replicas: 1,
      exposed: false,
      healthCheck,
      resourceClass: "large",
    };

    await store.services.put(custom);
    await store.services.put(named);

    expect(await store.services.get(customId)).toMatchObject({
      resourceClass: "custom",
      cpuMillicores: 750,
      memoryMb: 640,
    });
    expect(await store.services.get(namedId)).toMatchObject({ resourceClass: "large" });
    const [customRow] =
      await sql`select cpu_millicores, memory_mb from service where id = ${customId}`;
    expect(customRow.cpu_millicores).toBe(750);
    expect(customRow.memory_mb).toBe(640);
    const [namedRow] =
      await sql`select cpu_millicores, memory_mb from service where id = ${namedId}`;
    expect(namedRow.cpu_millicores).toBeNull();
    expect(namedRow.memory_mb).toBeNull();
  });

  test("the audit store only inserts: no update or delete is exposed, and a repeat append keeps one row", async () => {
    expect(Object.keys(store.audit).sort()).toEqual(["append", "list"]);

    const first = {
      id: crypto.randomUUID(),
      actor: "user:test",
      action: "apiToken.create",
      target: "apiToken:test",
      result: "ok",
      at: new Date().toISOString(),
    };
    const second = {
      ...first,
      id: crypto.randomUUID(),
      action: "domain.add",
      at: new Date().toISOString(),
    };

    await store.audit.append(first);
    await store.audit.append(first);
    await store.audit.append(second);

    expect(await countRows("audit_event", "id", first.id)).toBe(1);
    expect(await countRows("audit_event", "id", second.id)).toBe(1);
    const listed = await store.audit.list();
    expect(listed.map((event) => event.id)).toContain(first.id);
    expect(listed.map((event) => event.id)).toContain(second.id);
  });
});
