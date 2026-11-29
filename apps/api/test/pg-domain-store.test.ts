import { describe, expect, test } from "bun:test";
import { Conflict } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { generateKey, type KeyBytes } from "@/crypto/envelope";
import {
  AcmeGateway,
  accountThumbprint,
  http01Presenter,
  type IssuedCertificate,
  issueCertificate,
  openIssuedCertificate,
} from "@/domains/acme";
import type { DomainRow } from "@/domains/custom";
import { DomainStore } from "@/domains/custom";
import { PgDomainStoreLive } from "@/domains/pg-domain-store";
import { accountKeyPem, fakeGateway, selfSignedPem } from "./support/acme-fakes";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// A service in a fresh organization, the parent a domain row needs.
const seedService = async (sql: Bun.SQL, suffix: string): Promise<string> => {
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'Domain test org', ${`dom-org-${suffix}`}) returning id`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${org.id}, 'Domain test project', ${`dom-prj-${suffix}`}) returning id`;
  const [env] = await sql`insert into environment (id, project_id, name, kind)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
  const [service] = await sql`insert into service
    (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
    values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'web', 8080, '{}'::jsonb, 'small', 1, false) returning id`;
  return service.id as string;
};

// One certificate issued for the host under the KEK, with every edge confirming (the fakes of support/acme-fakes.ts).
const issueFor = async (host: string, kek: KeyBytes): Promise<IssuedCertificate> => {
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
    tokenFor: () => "T".repeat(43),
  });
  return Effect.runPromise(
    issueCertificate({
      identifiers: [host],
      kek,
      binding: `tls:${host}`,
      version: 1,
      presenter: http01Presenter({
        status: "renewing",
        edges: [{ id: "edge-a", healthy: true }],
        accountThumbprint: accountThumbprint(await accountKeyPem()),
        publish: (entries) => Effect.succeed(entries.map((entry) => entry.edgeId)),
        withdraw: () => Effect.void,
      }),
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
};

describe.skipIf(!hasDb)("postgres domain store", () => {
  test("the renewal's status and certificate writes land on the row, and the certificate opens through the KEK", async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const serviceId = await seedService(sql, suffix);
      const host = `ren-${suffix}.example.com`;
      const kek = generateKey();
      const issued = await issueFor(host, kek);
      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* DomainStore;
          yield* store.insert({
            id: crypto.randomUUID(),
            host,
            serviceId,
            verificationToken: "a".repeat(64),
            status: "active",
            verifiedAt: new Date(),
          });
          yield* store.setStatus(host, "renewing");
        }).pipe(Effect.provide(PgDomainStoreLive)),
      );
      const [during] = await sql`select status from domain where host = ${host}`;
      expect(during?.status).toBe("renewing");

      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* DomainStore;
          yield* store.saveCertificate(host, issued);
        }).pipe(Effect.provide(PgDomainStoreLive)),
      );
      const [row] = await sql`select status, cert_expires_at, cert_wrapped_dek, cert_items
        from domain where host = ${host}`;
      expect(row?.status).toBe("active");
      expect(row?.cert_expires_at).toBeInstanceOf(Date);
      // The row holds the wrapped DEK and the items sealed under it, never the DEK or the key in clear.
      expect(JSON.stringify(row)).not.toContain("PRIVATE KEY");
      const opened = await Effect.runPromise(
        openIssuedCertificate(kek, {
          names: issued.names,
          wrappedDek: row?.cert_wrapped_dek,
          items: row?.cert_items,
        }),
      );
      expect(opened.certificatePem).toContain("BEGIN CERTIFICATE");
      expect(opened.keyPem).toContain("PRIVATE KEY");
    } finally {
      await sql.close();
    }
  });

  test("a second insert of the same host is refused with a Conflict, not a database error", async () => {
    const sql = new Bun.SQL(url);
    try {
      const suffix = crypto.randomUUID().slice(0, 8);
      const serviceId = await seedService(sql, suffix);

      const host = `dom-${suffix}.example.com`;
      const row = (token: string): DomainRow => ({
        id: crypto.randomUUID(),
        host,
        serviceId,
        verificationToken: token,
        status: "pending_verification",
        verifiedAt: null,
      });
      const loser = await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* DomainStore;
          yield* store.insert(row("a".repeat(64)));
          return yield* Effect.flip(store.insert(row("b".repeat(64))));
        }).pipe(Effect.provide(PgDomainStoreLive)),
      );
      expect(loser).toBeInstanceOf(Conflict);
    } finally {
      await sql.close();
    }
  });
});
