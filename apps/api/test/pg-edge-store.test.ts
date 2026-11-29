import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import { makeEdgeStore } from "@/domains/pg-edge-store";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const DELIVERY_KEY = `${"A".repeat(87)}=`;
const DIGEST = `sha256:${"a".repeat(64)}`;

describe.skipIf(!hasDb)("postgres edge store", () => {
  test("the edge source reads the org's edge VMs, its hosts with their replica addresses, and the host's organization", async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const host = `edge-${suffix}.example.com`;
      const [org] = await sql`insert into organization (id, name, slug)
        values (gen_random_uuid(), 'Edge test org', ${`edge-org-${suffix}`}) returning id`;
      const [project] = await sql`insert into project (id, org_id, name, slug)
        values (gen_random_uuid(), ${org.id}, 'Edge test project', ${`edge-prj-${suffix}`}) returning id`;
      const [env] = await sql`insert into environment (id, project_id, name, kind)
        values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
      const [service] = await sql`insert into service
        (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
        values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'shop', 8080,
          '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb,
          'small', 1, true) returning id`;
      const [edge] =
        await sql`insert into vm (id, org_id, name, roles, state, last_seen_at, delivery_public_key)
        values (gen_random_uuid(), ${org.id}, ${`edge-${suffix}`}, '["edge"]'::jsonb, 'ready', now(),
          ${DELIVERY_KEY}) returning id`;
      const [worker] = await sql`insert into vm (id, org_id, name, roles, state)
        values (gen_random_uuid(), ${org.id}, ${`worker-${suffix}`}, '["worker"]'::jsonb, 'ready') returning id`;
      const [release] = await sql`insert into release (id, service_id, number, image_digest, status)
        values (gen_random_uuid(), ${service.id}, 1, ${DIGEST}, 'live') returning id`;
      await sql`insert into replica (id, release_id, vm_id, ip, status)
        values (gen_random_uuid(), ${release.id}, ${worker.id}, '10.96.0.2', 'running')`;
      await sql`insert into domain (id, service_id, host, kind, verification_token, status)
        values (gen_random_uuid(), ${service.id}, ${host}, 'custom', ${"t".repeat(64)}, 'active')`;

      // The database client lives in the scope that runs the reads: the store's queries need it open.
      const reads = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const store = makeEdgeStore(yield* makePanelDrizzle);
            return {
              orgOf: yield* store.orgOf(host),
              absent: yield* store.orgOf(`absent-${suffix}.example.com`),
              vms: yield* store.vmsOf(org.id),
              targets: yield* store.hostTargetsOf(org.id),
            };
          }),
        ).pipe(Effect.provide(PanelDbLive)),
      );
      expect(reads.orgOf).toBe(org.id);
      expect(reads.absent).toBeNull();

      const seen = reads.vms.find((vm) => vm.id === edge.id);
      expect(seen?.roles).toEqual(["edge"]);
      expect(seen?.state).toBe("ready");
      expect(seen?.lastSeenAt).toBeGreaterThan(Date.now() - 60_000);
      expect(seen?.deliveryPublicKey).toBe(DELIVERY_KEY);

      const target = reads.targets.find((item) => item.host === host);
      expect(target?.serviceId).toBe(service.id);
      expect(target?.port).toBe(8080);
      expect(target?.health?.path).toBe("/healthz");
      expect(target?.ips).toEqual(["10.96.0.2"]);
    } finally {
      await sql.close();
    }
  });
  // Bug edge-stale-upstreams: every replica row with an address was routed, so after a few deploys the edge held the stopped
  // replicas of failed and superseded releases, and requests landing on them timed out. Only running replicas of the serving
  // release are routed: the deploying release's while its traffic is shifted, else the live release's.
  test("a host routes only the running replicas of the deploying release, else of the live release", async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const host = `stale-${suffix}.example.com`;
      const [org] = await sql`insert into organization (id, name, slug)
        values (gen_random_uuid(), 'Stale test org', ${`stale-org-${suffix}`}) returning id`;
      const [project] = await sql`insert into project (id, org_id, name, slug)
        values (gen_random_uuid(), ${org.id}, 'Stale project', ${`stale-prj-${suffix}`}) returning id`;
      const [env] = await sql`insert into environment (id, project_id, name, kind)
        values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
      const [service] = await sql`insert into service
        (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
        values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'shop', 8080,
          '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb,
          'small', 1, true) returning id`;
      const [worker] = await sql`insert into vm (id, org_id, name, roles, state)
        values (gen_random_uuid(), ${org.id}, ${`worker-${suffix}`}, '["worker"]'::jsonb, 'ready') returning id`;
      await sql`insert into domain (id, service_id, host, kind, verification_token, status)
        values (gen_random_uuid(), ${service.id}, ${host}, 'custom', ${"t".repeat(64)}, 'active')`;
      const release = async (number: number, status: string) =>
        (
          await sql`insert into release (id, service_id, number, image_digest, status)
            values (gen_random_uuid(), ${service.id}, ${number}, ${DIGEST}, ${status}) returning id`
        )[0].id as string;
      const replica = (releaseId: string, ip: string, status: string) =>
        sql`insert into replica (id, release_id, vm_id, ip, status)
          values (gen_random_uuid(), ${releaseId}, ${worker.id}, ${ip}, ${status})`;
      await replica(await release(1, "failed"), "10.96.0.2", "stopped");
      await replica(await release(2, "superseded"), "10.96.0.3", "stopped");
      const live = await release(3, "live");
      await replica(live, "10.96.0.4", "running");
      await replica(live, "10.96.0.5", "stopped");
      const deploying = await release(4, "deploying");
      await replica(deploying, "10.96.0.6", "placed");

      const ipsNow = () =>
        Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const targets = yield* makeEdgeStore(yield* makePanelDrizzle).hostTargetsOf(org.id);
              return targets.find((item) => item.host === host)?.ips;
            }),
          ).pipe(Effect.provide(PanelDbLive)),
        );
      // The deploying release has no running replica yet: the live release serves.
      expect(await ipsNow()).toEqual(["10.96.0.4"]);
      // Once a deploying replica runs, the shift routes to the deploying release only.
      await replica(deploying, "10.96.0.7", "running");
      expect(await ipsNow()).toEqual(["10.96.0.7"]);
    } finally {
      await sql.close();
    }
  });
  test("the certificate hosts of an organization are the domains with a stored pair in a serving status, of its own scopes", async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const [org] = await sql`insert into organization (id, name, slug)
        values (gen_random_uuid(), 'Cert test org', ${`cert-org-${suffix}`}) returning id`;
      const [otherOrg] = await sql`insert into organization (id, name, slug)
        values (gen_random_uuid(), 'Cert other org', ${`cert-oth-${suffix}`}) returning id`;
      const [project] = await sql`insert into project (id, org_id, name, slug)
        values (gen_random_uuid(), ${org.id}, 'Cert project', ${`cert-prj-${suffix}`}) returning id`;
      const [otherProject] = await sql`insert into project (id, org_id, name, slug)
        values (gen_random_uuid(), ${otherOrg.id}, 'Cert other project', ${`cert-oprj-${suffix}`}) returning id`;
      const [env] = await sql`insert into environment (id, project_id, name, kind)
        values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
      const [otherEnv] = await sql`insert into environment (id, project_id, name, kind)
        values (gen_random_uuid(), ${otherProject.id}, 'prod', 'standard') returning id`;
      const serviceOf = (name: string, scopeType: string, scopeId: string, envId: string) =>
        sql`insert into service
          (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
          values (gen_random_uuid(), ${scopeType}, ${scopeId}, ${envId}, ${name}, 8080,
            '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb,
            'small', 1, true) returning id`;
      const [service] = await serviceOf("svc", "project", project.id, env.id);
      const [orgService] = await serviceOf("org-svc", "organization", org.id, env.id);
      const [otherService] = await serviceOf("other-svc", "project", otherProject.id, otherEnv.id);
      // A stored pair is the sealed material of the row: both columns set. A row without it has no pair yet.
      const domainRow = (serviceId: string, host: string, status: string, stored: boolean) =>
        sql`insert into domain (id, service_id, host, kind, verification_token, status, cert_items, cert_wrapped_dek)
          values (gen_random_uuid(), ${serviceId}, ${host}, 'custom', ${"t".repeat(64)}, ${status},
            ${stored ? "[]" : null}::jsonb, ${stored ? '{"v":1}' : null}::jsonb)`;
      const active = `a-${suffix}.example.com`;
      const renewing = `r-${suffix}.example.com`;
      const failed = `f-${suffix}.example.com`;
      const orgScoped = `o-${suffix}.example.com`;
      const unstored = `u-${suffix}.example.com`;
      const issuing = `i-${suffix}.example.com`;
      const foreign = `x-${suffix}.example.com`;
      await domainRow(service.id, active, "active", true);
      await domainRow(service.id, renewing, "renewing", true);
      await domainRow(service.id, failed, "renewal_failed", true);
      await domainRow(orgService.id, orgScoped, "active", true);
      await domainRow(service.id, unstored, "active", false);
      await domainRow(service.id, issuing, "issuing", false);
      await domainRow(otherService.id, foreign, "active", true);

      const hosts = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const store = makeEdgeStore(yield* makePanelDrizzle);
            return yield* store.certificateHostsOf(org.id);
          }),
        ).pipe(Effect.provide(PanelDbLive)),
      );
      expect([...hosts].sort()).toEqual([active, failed, orgScoped, renewing].sort());
    } finally {
      await sql.close();
    }
  });
});
