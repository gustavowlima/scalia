import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import type { KeyBytes } from "@/crypto/envelope";
import type { ChallengeEntry } from "@/domains/acme";
import { AcmeAccountMemoryLive, ensureAccountKey } from "@/domains/acme-account";
import { renewWithAccount } from "@/domains/acme-account-renewal";
import { PanelStoreDomainStoreLive } from "@/domains/panel-store-domains";
import { createInMemoryStore, type DomainRecord } from "@/rpc/store";
import { fakeGateway, selfSignedPem, vmDeliveryKey } from "./support/acme-fakes";

const DIRECTORY = "https://acme.example.test/directory";
const HOST = "shop.example.test";
const kekOf = (fill: number): KeyBytes => new Uint8Array(32).fill(fill) as KeyBytes;

// The domain row the renewal reads and writes: an in-memory store, the adapter the in-memory mode uses.
const storeWith = async (status: string) => {
  const store = createInMemoryStore();
  const domain: DomainRecord = {
    id: "dom-1",
    serviceId: "svc-1",
    host: HOST,
    kind: "custom",
    status,
    verificationToken: "t".repeat(64),
    expectedTxt: `_scalia-verify.${HOST} TXT scalia-verify=${"t".repeat(64)}`,
  };
  await store.domains.insert(domain);
  return store;
};
const statusOf = async (store: ReturnType<typeof createInMemoryStore>) =>
  (await store.domains.byHost(HOST))?.status;

const certificate = {
  id: "cert-1",
  hostname: HOST,
  expiresAt: new Date(Date.now() + 10 * 86_400_000),
};

// The renewal publishes nothing in the tests that never reach ACME, so there is no order to present.
const edgeless = {
  edges: Effect.succeed([]),
  publish: () => Effect.succeed([]),
  withdraw: () => Effect.void,
  install: () => Effect.void,
};

test("a renewal of an active domain moves it through renewing to active and plans the challenge with the stored status", async () => {
  const store = await storeWith("active");
  const delivery = await vmDeliveryKey();
  const seenKeys: string[] = [];
  const published: ChallengeEntry[] = [];
  let statusDuringOrder: string | undefined;
  const shape = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
  }).shape;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  const account = await Effect.runPromise(
    Effect.gen(function* () {
      const key = yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(4) });
      yield* renewWithAccount({
        directoryUrl: DIRECTORY,
        kek: kekOf(4),
        gateway: (pem) =>
          Effect.sync(() => {
            seenKeys.push(pem);
            return shape;
          }),
        edges: Effect.succeed([
          { id: "edge-a", healthy: true, deliveryPublicKey: delivery.publicKey },
        ]),
        publish: (entries) =>
          Effect.promise(async () => {
            statusDuringOrder = await statusOf(store);
            published.push(...entries);
            return entries.map((entry) => entry.edgeId);
          }),
        withdraw: () => Effect.void,
        install: () => Effect.void,
      })(certificate);
      return key;
    }).pipe(Effect.provide(layers)),
  );
  expect(seenKeys).toEqual([account.pem]);
  expect(published).toHaveLength(1);
  expect(published[0]?.keyAuthorization.endsWith(`.${account.thumbprint}`)).toBe(true);
  // The row was renewing while the order ran, and it is active with its new expiry afterwards.
  expect(statusDuringOrder).toBe("renewing");
  expect(await statusOf(store)).toBe("active");
  expect((await store.domains.byHost(HOST))?.certExpiresAt).toBeTruthy();
});

test("a renewal whose KEK cannot open the stored account key never reaches ACME, and the domain is renewal_failed", async () => {
  const store = await storeWith("active");
  let gatewayCalls = 0;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  const failure = await Effect.runPromise(
    Effect.gen(function* () {
      yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(5) });
      return yield* Effect.flip(
        renewWithAccount({
          directoryUrl: DIRECTORY,
          kek: kekOf(6),
          gateway: () =>
            Effect.sync(() => {
              gatewayCalls += 1;
              return fakeGateway({ challengeTypes: ["http-01"], certificatePem: "" }).shape;
            }),
          ...edgeless,
        })(certificate),
      );
    }).pipe(Effect.provide(layers)),
  );
  expect(gatewayCalls).toBe(0);
  expect(failure.cause).toContain("ACME account");
  expect(await statusOf(store)).toBe("renewal_failed");
});

test("a domain that cannot move to renewing is refused with its cause and fix, and its row is not written", async () => {
  const store = await storeWith("pending_verification");
  let gatewayCalls = 0;
  const failure = await Effect.runPromise(
    Effect.flip(
      renewWithAccount({
        directoryUrl: DIRECTORY,
        kek: kekOf(7),
        gateway: () =>
          Effect.sync(() => {
            gatewayCalls += 1;
            return fakeGateway({ challengeTypes: ["http-01"], certificatePem: "" }).shape;
          }),
        ...edgeless,
      })(certificate).pipe(
        Effect.provide(Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store))),
      ),
    ),
  );
  expect(gatewayCalls).toBe(0);
  expect(failure.cause).toContain("pending_verification");
  expect(failure.fix.length).toBeGreaterThan(0);
  expect(await statusOf(store)).toBe("pending_verification");
});

test("a retry from renewal_failed whose edge does not confirm ends in renewal_failed again", async () => {
  const store = await storeWith("renewal_failed");
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  const failure = await Effect.runPromise(
    Effect.flip(
      renewWithAccount({
        directoryUrl: DIRECTORY,
        kek: kekOf(8),
        gateway: () =>
          Effect.succeed(
            fakeGateway({
              challengeTypes: ["http-01"],
              certificatePem: "",
            }).shape,
          ),
        edges: Effect.succeed([{ id: "edge-a", healthy: true, deliveryPublicKey: null }]),
        publish: () => Effect.succeed([]),
        withdraw: () => Effect.void,
        install: () => Effect.void,
      })(certificate).pipe(Effect.provide(layers)),
    ),
  );
  expect(failure.cause).toContain("edge-a");
  expect(await statusOf(store)).toBe("renewal_failed");
});

// Bug (assessed 2026-11-28, sc004 run): a verified domain never got its first certificate. The state machine plans that path
// (verified -> issuing -> active), but the renewal only ran from active or renewal_failed. The first issuance runs from verified
// through issuing, and a failure returns the domain to verified, so the daily job tries again.
test("the first issuance of a verified domain runs through issuing and ends active", async () => {
  const store = await storeWith("verified");
  const delivery = await vmDeliveryKey();
  let statusDuringOrder: string | undefined;
  const shape = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(new Date(Date.now() + 90 * 86_400_000)),
  }).shape;
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  await Effect.runPromise(
    renewWithAccount({
      directoryUrl: DIRECTORY,
      kek: kekOf(9),
      gateway: () => Effect.succeed(shape),
      edges: Effect.succeed([
        { id: "edge-a", healthy: true, deliveryPublicKey: delivery.publicKey },
      ]),
      publish: (entries) =>
        Effect.promise(async () => {
          statusDuringOrder = await statusOf(store);
          return entries.map((entry) => entry.edgeId);
        }),
      withdraw: () => Effect.void,
      install: () => Effect.void,
    })({ ...certificate, expiresAt: null }).pipe(Effect.provide(layers)),
  );
  expect(statusDuringOrder).toBe("issuing");
  expect(await statusOf(store)).toBe("active");
});

test("a first issuance that fails returns the domain to verified, so the daily job tries it again", async () => {
  const store = await storeWith("verified");
  const layers = Layer.merge(AcmeAccountMemoryLive, PanelStoreDomainStoreLive(store));
  await Effect.runPromise(
    Effect.flip(
      renewWithAccount({
        directoryUrl: DIRECTORY,
        kek: kekOf(10),
        gateway: () =>
          Effect.succeed(fakeGateway({ challengeTypes: ["http-01"], certificatePem: "" }).shape),
        edges: Effect.succeed([{ id: "edge-a", healthy: true, deliveryPublicKey: null }]),
        publish: () => Effect.succeed([]),
        withdraw: () => Effect.void,
        install: () => Effect.void,
      })({ ...certificate, expiresAt: null }).pipe(Effect.provide(layers)),
    ),
  );
  expect(await statusOf(store)).toBe("verified");
});
