// spec auto-subdomain against scalia_test: the automatic host of an exposed service is recorded once, and the platform's wildcard
// joins the certificates the edges load once it is stored. Runs only when a test database is configured, and refuses any
// database whose name does not end in _test.
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import { makeEdgeStore } from "@/domains/pg-edge-store";
import { platformCertificatesPg } from "@/domains/platform-certificate";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const withStore = <A>(
  base: string | undefined,
  use: (store: ReturnType<typeof makeEdgeStore>) => Effect.Effect<A>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* makePanelDrizzle;
        return yield* use(makeEdgeStore(db, base === undefined ? {} : { base }));
      }),
    ).pipe(Effect.provide(PanelDbLive)),
  );

test.skipIf(!hasDb)(
  "an exposed service gets its automatic host once; a hidden one, or a panel without a base, gets none",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const base = `apps-${suffix}.example.com`;
      const [org] = await sql`insert into organization (id, name, slug)
        values (gen_random_uuid(), 'auto org', ${`auto-org-${suffix}`}) returning id`;
      const [project] = await sql`insert into project (id, org_id, name, slug)
        values (gen_random_uuid(), ${org.id}, 'web', ${`web${suffix}`}) returning id, slug`;
      const [env] = await sql`insert into environment (id, project_id, name, kind)
        values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
      const service = async (name: string, exposed: boolean) =>
        (
          await sql`insert into service (id, scope_type, scope_id, env_id, name, replicas, exposed)
            values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, ${name}, 1, ${exposed}) returning id`
        )[0].id as string;
      const shown = await service("api", true);
      const hidden = await service("worker", false);

      const host = `api-prod-${project.slug}.${base}`;
      expect(await withStore(base, (store) => store.ensureAutoHost(shown))).toBe(host);
      expect(await withStore(base, (store) => store.ensureAutoHost(shown))).toBe(host);
      expect(await withStore(base, (store) => store.ensureAutoHost(hidden))).toBeNull();
      expect(await withStore(undefined, (store) => store.ensureAutoHost(shown))).toBeNull();
      const rows = await sql`select kind, status from domain where host = ${host}`;
      expect(rows.map((row: { kind: string; status: string }) => [row.kind, row.status])).toEqual([
        ["auto", "active"],
      ]);
      // The automatic host is routed like a custom one (its replicas, once it has some).
      const targets = await withStore(base, (store) => store.hostTargetsOf(org.id));
      expect(targets.map((target) => target.host)).toContain(host);

      // The wildcard is loaded by the edges once it is stored, and not before.
      expect(await withStore(base, (store) => store.certificateHostsOf(org.id))).not.toContain(
        `*.${base}`,
      );
      await sql`insert into platform_certificate (host, cert_items, cert_wrapped_dek, version, expires_at)
        values (${`*.${base}`}, '[]'::jsonb, '{}'::jsonb, 1, now() + interval '60 days')`;
      expect(await withStore(base, (store) => store.certificateHostsOf(org.id))).toContain(
        `*.${base}`,
      );
    } finally {
      await sql.close();
    }
  },
);

// Found on OrbStack: the wildcard's version is the issue time in milliseconds (as the custom-domain renewal's), which an integer
// column cannot hold, so the save died after every edge had installed the certificate, and nothing was stored.
test.skipIf(!hasDb)("the wildcard is stored with a millisecond version and read back", async () => {
  const host = `*.v-${crypto.randomUUID().slice(0, 8)}.example.com`;
  const version = Date.now();
  const issued = {
    names: [host],
    certificatePem: "PEM",
    notAfter: new Date(Date.now() + 90 * 86_400_000),
    wrappedDek: { iv: "aa", ciphertext: "bb" },
    items: [],
  };
  const stored = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const certificates = platformCertificatesPg(yield* makePanelDrizzle);
        // The issued certificate is test data: only its expiry, items and wrapped key are written, so its key fields are fakes.
        yield* certificates.save(host, issued as never, version);
        return yield* certificates.get(host);
      }),
    ).pipe(Effect.provide(PanelDbLive)),
  );
  expect(stored?.version).toBe(version);
});
