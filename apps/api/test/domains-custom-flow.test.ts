import { expect, test } from "bun:test";
import { Conflict, NotFound, ValidationError } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import type { DomainRow, TxtResolverShape } from "@/domains/custom";
import {
  addCustomDomain,
  DnsUnavailable,
  DomainStore,
  removeCustomDomain,
  TxtResolver,
  verifyCustomDomain,
} from "@/domains/custom";

// In-memory fakes for the two ports. The store enforces one row per host, as the unique index does.
const fakeStore = () => {
  const rows = new Map<string, DomainRow>();
  const store = {
    findByHost: (host: string) => Effect.sync(() => rows.get(host) ?? null),
    insert: (row: DomainRow) =>
      rows.has(row.host)
        ? Effect.fail(new Conflict({ cause: "duplicate host", fix: "choose another host" }))
        : Effect.sync(() => void rows.set(row.host, row)),
    update: (host: string, patch: { status: DomainRow["status"]; verifiedAt: Date }) =>
      Effect.sync(() => {
        const row = rows.get(host);
        if (row) rows.set(host, { ...row, ...patch });
      }),
    setStatus: (host: string, status: DomainRow["status"]) =>
      Effect.sync(() => {
        const row = rows.get(host);
        if (row) rows.set(host, { ...row, status });
      }),
    saveCertificate: (host: string) =>
      Effect.sync(() => {
        const row = rows.get(host);
        if (row) rows.set(host, { ...row, status: "active" });
      }),
    remove: (host: string) => Effect.sync(() => void rows.delete(host)),
  };
  return { rows, store };
};

const fakeDns = (records: Record<string, string[]>) => {
  const lookups: string[] = [];
  return {
    lookups,
    resolver: {
      txt: (name: string) =>
        Effect.sync(() => {
          lookups.push(name);
          return records[name] ?? [];
        }),
    },
  };
};

const layer = (store: ReturnType<typeof fakeStore>["store"], dns: TxtResolverShape) =>
  Layer.merge(Layer.succeed(DomainStore, store), Layer.succeed(TxtResolver, dns));

test("add validates the host, stores a pending row and returns the TXT record to create", async () => {
  const { rows, store } = fakeStore();
  const dns = fakeDns({});
  const added = await Effect.runPromise(
    addCustomDomain({ host: "App.Example.com", serviceId: "svc-1" }).pipe(
      Effect.provide(layer(store, dns.resolver)),
    ),
  );
  expect(added.host).toBe("app.example.com");
  expect(added.status).toBe("pending_verification");
  expect(added.txt.name).toBe("_scalia-verify.app.example.com");
  expect(added.txt.value).toMatch(/^scalia-verify=[0-9a-f]{64}$/);
  expect(rows.get("app.example.com")?.serviceId).toBe("svc-1");
});

test("a host already registered anywhere on the platform is refused with Conflict", async () => {
  const { store } = fakeStore();
  const dns = fakeDns({});
  const program = addCustomDomain({ host: "app.example.com", serviceId: "svc-1" });
  await Effect.runPromise(program.pipe(Effect.provide(layer(store, dns.resolver))));
  const again = await Effect.runPromise(
    Effect.flip(
      addCustomDomain({ host: "app.example.com", serviceId: "svc-2" }).pipe(
        Effect.provide(layer(store, dns.resolver)),
      ),
    ),
  );
  expect(again).toBeInstanceOf(Conflict);
});

test("an invalid host is refused before any store call", async () => {
  const { rows, store } = fakeStore();
  const dns = fakeDns({});
  const error = await Effect.runPromise(
    Effect.flip(
      addCustomDomain({ host: "*.example.com", serviceId: "svc-1" }).pipe(
        Effect.provide(layer(store, dns.resolver)),
      ),
    ),
  );
  expect(error).toBeInstanceOf(ValidationError);
  expect(rows.size).toBe(0);
});

test("verify needs the TXT record with the exact token, then moves to verified once", async () => {
  const { rows, store } = fakeStore();
  const empty = fakeDns({});
  const added = await Effect.runPromise(
    addCustomDomain({ host: "app.example.com", serviceId: "svc-1" }).pipe(
      Effect.provide(layer(store, empty.resolver)),
    ),
  );
  const missing = await Effect.runPromise(
    Effect.flip(
      verifyCustomDomain("app.example.com").pipe(Effect.provide(layer(store, empty.resolver))),
    ),
  );
  expect(missing).toBeInstanceOf(Conflict);
  expect(rows.get("app.example.com")?.status).toBe("pending_verification");

  const wrongToken = fakeDns({ [added.txt.name]: [`scalia-verify=${"0".repeat(64)}`] });
  const wrong = await Effect.runPromise(
    Effect.flip(
      verifyCustomDomain("app.example.com").pipe(Effect.provide(layer(store, wrongToken.resolver))),
    ),
  );
  expect(wrong).toBeInstanceOf(Conflict);

  const right = fakeDns({ [added.txt.name]: ["unrelated", added.txt.value] });
  const verified = await Effect.runPromise(
    verifyCustomDomain("app.example.com").pipe(Effect.provide(layer(store, right.resolver))),
  );
  expect(verified.status).toBe("verified");
  expect(rows.get("app.example.com")?.verifiedAt).toBeInstanceOf(Date);

  // Idempotent: a verified domain answers without a DNS lookup.
  const again = await Effect.runPromise(
    verifyCustomDomain("app.example.com").pipe(Effect.provide(layer(store, right.resolver))),
  );
  expect(again.status).toBe("verified");
  expect(right.lookups).toHaveLength(1);
});

test("a DNS failure during verify is reported, not read as a missing record", async () => {
  const { store } = fakeStore();
  const dns = fakeDns({});
  await Effect.runPromise(
    addCustomDomain({ host: "app.example.com", serviceId: "svc-1" }).pipe(
      Effect.provide(layer(store, dns.resolver)),
    ),
  );
  const broken = {
    txt: () => Effect.fail(new DnsUnavailable({ cause: "SERVFAIL", fix: "retry later" })),
  };
  const error = await Effect.runPromise(
    Effect.flip(verifyCustomDomain("app.example.com").pipe(Effect.provide(layer(store, broken)))),
  );
  expect(error).toBeInstanceOf(DnsUnavailable);
});

test("remove deletes the row, and a missing domain is NotFound", async () => {
  const { rows, store } = fakeStore();
  const dns = fakeDns({});
  await Effect.runPromise(
    addCustomDomain({ host: "app.example.com", serviceId: "svc-1" }).pipe(
      Effect.provide(layer(store, dns.resolver)),
    ),
  );
  await Effect.runPromise(
    removeCustomDomain("app.example.com").pipe(Effect.provide(layer(store, dns.resolver))),
  );
  expect(rows.size).toBe(0);
  const error = await Effect.runPromise(
    Effect.flip(
      removeCustomDomain("app.example.com").pipe(Effect.provide(layer(store, dns.resolver))),
    ),
  );
  expect(error).toBeInstanceOf(NotFound);
});
