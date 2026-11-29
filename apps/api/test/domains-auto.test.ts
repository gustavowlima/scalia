import { expect, test } from "bun:test";
import { ValidationError } from "@scalia/contracts";
import { Effect, Layer, Schedule } from "effect";
import { generateKey } from "@/crypto/envelope";
import { AcmeGateway, dns01Value } from "@/domains/acme";
import type { DnsProviderShape } from "@/domains/auto";
import { DnsProvider, issueWildcard, PropagationPending, wildcardFor } from "@/domains/auto";
import { TxtResolver } from "@/domains/custom";
import { fakeDnsProvider, fakeGateway, selfSignedPem } from "./support/acme-fakes";

const future = new Date(Date.now() + 90 * 86_400_000);
// Propagation schedule with no delay: a test passes the schedule, not a numeric timeout.
const noWait = Schedule.recurs(5);

// A resolver that reads the provider's records, and hides them for the first `lagReads` reads.
const laggingResolver = (records: Map<string, string[]>, lagReads: number) => {
  let reads = 0;
  return {
    txt: (name: string) =>
      Effect.sync(() => {
        reads += 1;
        return reads <= lagReads ? [] : (records.get(name) ?? []);
      }),
  };
};

const runWildcard = (
  gateway: ReturnType<typeof fakeGateway>,
  dns: ReturnType<typeof fakeDnsProvider>,
  lagReads: number,
  provider: DnsProviderShape = dns.provider,
) =>
  Effect.runPromise(
    Effect.flip(
      issueWildcard({
        base: "apps.example.com",
        kek: generateKey(),
        version: 1,
        propagation: noWait,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(AcmeGateway, gateway.shape),
            Layer.succeed(DnsProvider, provider),
            Layer.succeed(TxtResolver, laggingResolver(dns.records, lagReads)),
          ),
        ),
      ),
    ),
  );

test("the wildcard covers one level under the base domain, and an invalid base is refused", async () => {
  expect(await Effect.runPromise(wildcardFor("apps.example.com"))).toBe("*.apps.example.com");
  const error = await Effect.runPromise(Effect.flip(wildcardFor("localhost")));
  expect(error).toBeInstanceOf(ValidationError);
});

test("the wildcard is issued by DNS-01 at _acme-challenge.<base>, after the TXT record is visible", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["dns-01"],
    certificatePem: await selfSignedPem(future),
  });
  const dns = fakeDnsProvider();
  const issued = await Effect.runPromise(
    issueWildcard({
      base: "apps.example.com",
      kek: generateKey(),
      version: 1,
      propagation: noWait,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(AcmeGateway, gateway.shape),
          Layer.succeed(DnsProvider, dns.provider),
          Layer.succeed(TxtResolver, laggingResolver(dns.records, 2)),
        ),
      ),
    ),
  );
  expect(issued.names).toEqual(["*.apps.example.com"]);
  expect(issued.items.map((item) => item.name)).toEqual([
    "tls-cert:*.apps.example.com",
    "tls-key:*.apps.example.com",
  ]);
  const sets = dns.calls.filter((call) => call.op === "set");
  expect(sets).toHaveLength(1);
  expect(sets[0]?.name).toBe("_acme-challenge.apps.example.com");
  expect(sets[0]?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // The record is removed after the order, and the server validated the challenge once.
  expect(dns.calls.at(-1)?.op).toBe("remove");
  expect(gateway.validated).toHaveLength(1);
});

test("the TXT value the provider receives is the DNS-01 digest of the key authorization", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["dns-01"],
    certificatePem: await selfSignedPem(future),
  });
  const dns = fakeDnsProvider();
  await Effect.runPromise(
    issueWildcard({
      base: "apps.example.com",
      kek: generateKey(),
      version: 1,
      propagation: noWait,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(AcmeGateway, gateway.shape),
          Layer.succeed(DnsProvider, dns.provider),
          Layer.succeed(TxtResolver, laggingResolver(dns.records, 0)),
        ),
      ),
    ),
  );
  expect(dns.calls[0]?.value).toBe(dns01Value(`${"dns01".padEnd(43, "T")}.KEYTHUMB`));
});

test("a TXT record that never becomes visible fails with PropagationPending and is still removed", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["dns-01"],
    certificatePem: await selfSignedPem(future),
  });
  const dns = fakeDnsProvider();
  const error = await runWildcard(gateway, dns, Number.POSITIVE_INFINITY);
  expect(error).toBeInstanceOf(PropagationPending);
  expect(dns.calls.at(-1)?.op).toBe("remove");
  expect(gateway.validated).toHaveLength(0);
});

test("a provider that refuses the record stops the order before the server is asked to validate", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["dns-01"],
    certificatePem: await selfSignedPem(future),
  });
  const dns = fakeDnsProvider({ failSet: true });
  const error = await runWildcard(gateway, dns, 0);
  expect(error._tag).toBe("DnsProviderFailed");
  expect(gateway.validated).toHaveLength(0);
});
