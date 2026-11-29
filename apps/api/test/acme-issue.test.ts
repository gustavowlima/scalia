import { expect, test } from "bun:test";
import { Conflict } from "@scalia/contracts";
import { openDelivery } from "@scalia/delivery";
import { Effect, Layer } from "effect";
import { generateKey, type KeyBytes, open, unwrapDek } from "@/crypto/envelope";
import type { ChallengeEntry } from "@/domains/acme";
import {
  AcmeGateway,
  accountThumbprint,
  dns01Value,
  http01Presenter,
  issueCertificate,
  openIssuedCertificate,
} from "@/domains/acme";
import { deliverToEdges } from "@/domains/auto";
import { accountKeyPem, fakeGateway, selfSignedPem } from "./support/acme-fakes";

const verified = "verified" as const;
const edges = [
  { id: "edge-fra-1", healthy: true },
  { id: "edge-fra-2", healthy: true },
  { id: "edge-sao-1", healthy: false },
];
const future = new Date(Date.now() + 90 * 86_400_000);

// The publish port returns the edges that confirmed the entries: in these fakes every planned edge confirms.
const confirmAll = (entries: ReadonlyArray<{ readonly edgeId: string }>): ReadonlyArray<string> => [
  ...new Set(entries.map((entry) => entry.edgeId)),
];

test("the account thumbprint follows RFC 7638 for an EC P-256 key", async () => {
  const pem = await accountKeyPem();
  const thumbprint = accountThumbprint(pem);
  expect(thumbprint).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(accountThumbprint(pem)).toBe(thumbprint);
  const rsa = await rsaPem();
  expect(() => accountThumbprint(rsa)).toThrow();
});

const rsaPem = async (): Promise<string> => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`;
};

test("http-01 publishes the planned entries to healthy edges, then withdraws them after success", async () => {
  const accountKey = await accountKeyPem();
  const certificatePem = await selfSignedPem(future);
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem,
    tokenFor: () => "T".repeat(43),
  });
  const published: ChallengeEntry[][] = [];
  const withdrawn: ChallengeEntry[][] = [];
  const kek = generateKey();
  const issued = await Effect.runPromise(
    issueCertificate({
      identifiers: ["custom.example.org"],
      kek,
      binding: "custom:custom.example.org",
      version: 1,
      presenter: http01Presenter({
        status: verified,
        edges,
        accountThumbprint: accountThumbprint(accountKey),
        publish: (entries) =>
          Effect.sync(() => {
            published.push([...entries]);
            return confirmAll(entries);
          }),
        withdraw: (entries) => Effect.sync(() => void withdrawn.push([...entries])),
      }),
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
  expect(published).toHaveLength(1);
  expect(published[0]?.map((entry) => entry.edgeId)).toEqual(["edge-fra-1", "edge-fra-2"]);
  expect(published[0]?.[0]?.keyAuthorization).toBe(
    `${"T".repeat(43)}.${accountThumbprint(accountKey)}`,
  );
  expect(withdrawn).toEqual(published);
  expect(gateway.validated).toHaveLength(1);

  expect(issued.names).toEqual(["custom.example.org"]);
  expect(issued.notAfter.getTime()).toBeCloseTo(future.getTime(), -4);
  expect(issued.items.map((item) => item.name)).toEqual([
    "tls-cert:custom.example.org",
    "tls-key:custom.example.org",
  ]);
  // The key is sealed: it opens only with the DEK and the version AAD, and never appears in clear.
  const keyItem = issued.items[1];
  if (keyItem === undefined) throw new Error("key item missing");
  // The items are sealed under the certificate's own DEK, which the KEK wraps: the DEK is not the KEK, and the KEK
  // alone opens nothing.
  const dek = await unwrapDek(kek, issued.wrappedDek);
  expect(dek).not.toEqual(kek);
  const keyPlain = new TextDecoder().decode(
    await open(dek, keyItem.sealed, `${keyItem.binding}#v${keyItem.version}`),
  );
  expect(keyPlain).toContain("PRIVATE KEY");
  await expect(
    open(kek, keyItem.sealed, `${keyItem.binding}#v${keyItem.version}`),
  ).rejects.toThrow();
  expect(JSON.stringify(issued)).not.toContain("PRIVATE KEY");
});

test("a failed validation still withdraws every presented proof, and the failure reaches the caller", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: "",
    failValidation: true,
  });
  const withdrawn: unknown[] = [];
  const error = await Effect.runPromise(
    Effect.flip(
      issueCertificate({
        identifiers: ["custom.example.org"],
        kek: generateKey(),
        binding: "custom:custom.example.org",
        version: 1,
        presenter: http01Presenter({
          status: verified,
          edges,
          accountThumbprint: accountThumbprint(await accountKeyPem()),
          publish: (entries) => Effect.succeed(confirmAll(entries)),
          withdraw: (entries) => Effect.sync(() => void withdrawn.push(entries)),
        }),
      }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
    ),
  );
  expect(error._tag).toBe("AcmeFailure");
  expect(withdrawn).toHaveLength(1);
});

test("an order whose server offers no challenge of the requested type is refused with Conflict", async () => {
  const gateway = fakeGateway({ challengeTypes: ["dns-01"], certificatePem: "" });
  const error = await Effect.runPromise(
    Effect.flip(
      issueCertificate({
        identifiers: ["custom.example.org"],
        kek: generateKey(),
        binding: "custom:custom.example.org",
        version: 1,
        presenter: http01Presenter({
          status: verified,
          edges,
          accountThumbprint: accountThumbprint(await accountKeyPem()),
          publish: (entries) => Effect.succeed(confirmAll(entries)),
          withdraw: () => Effect.void,
        }),
      }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
    ),
  );
  expect(error).toBeInstanceOf(Conflict);
});

test("http-01 refuses a domain that is not verified, before anything is published", async () => {
  const published: unknown[] = [];
  const error = await Effect.runPromise(
    Effect.flip(
      http01Presenter({
        status: "pending_verification",
        edges,
        accountThumbprint: accountThumbprint(await accountKeyPem()),
        publish: (entries) =>
          Effect.sync(() => {
            published.push(entries);
            return confirmAll(entries);
          }),
        withdraw: () => Effect.void,
      }).present({
        identifier: "custom.example.org",
        challenge: { type: "http-01", token: "T".repeat(43), url: "u", status: "pending" } as never,
        keyAuthorization: "x",
      }),
    ),
  );
  expect(error).toBeInstanceOf(Conflict);
  expect(published).toHaveLength(0);
});

test("the DNS-01 TXT value is the unpadded base64url SHA-256 of the key authorization (RFC 8555 8.4)", () => {
  const value = dns01Value("token.thumbprint");
  expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(value, "base64url").toString("base64url")).toBe(value);
  expect(dns01Value("token.other")).not.toBe(value);
});

test("certificate items are delivered to each edge and open only with that edge's key", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(future),
    tokenFor: () => "T".repeat(43),
  });
  const kek = generateKey();
  const issued = await Effect.runPromise(
    issueCertificate({
      identifiers: ["custom.example.org"],
      kek,
      binding: "custom:custom.example.org",
      version: 2,
      presenter: http01Presenter({
        status: verified,
        edges,
        accountThumbprint: accountThumbprint(await accountKeyPem()),
        publish: (entries) => Effect.succeed(confirmAll(entries)),
        withdraw: () => Effect.void,
      }),
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
  const vm = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const vmPublic = new Uint8Array(await crypto.subtle.exportKey("raw", vm.publicKey)).toBase64();
  const other = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const dek = await unwrapDek(kek, issued.wrappedDek);
  const bundles = await Effect.runPromise(
    deliverToEdges(issued, [{ edgeId: "edge-fra-1", publicKey: vmPublic }], dek),
  );
  const delivered = await openDelivery(vm.privateKey, bundles[0]?.bundle ?? failTest());
  expect(delivered.map((item) => item.name)).toEqual([
    "tls-cert:custom.example.org",
    "tls-key:custom.example.org",
  ]);
  expect(delivered[0]?.version).toBe(2);
  expect(delivered[0]?.value).toContain("BEGIN CERTIFICATE");
  await expect(openDelivery(other.privateKey, bundles[0]?.bundle ?? failTest())).rejects.toThrow();
});

const failTest = (): never => {
  throw new Error("no bundle");
};

// One order of the custom domain under the given KEK, with every edge confirming (the fakes of support/acme-fakes.ts).
const issueUnder = async (kek: KeyBytes) => {
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: await selfSignedPem(future),
    tokenFor: () => "T".repeat(43),
  });
  return Effect.runPromise(
    issueCertificate({
      identifiers: ["custom.example.org"],
      kek,
      binding: "custom:custom.example.org",
      version: 3,
      presenter: http01Presenter({
        status: verified,
        edges,
        accountThumbprint: accountThumbprint(await accountKeyPem()),
        publish: (entries) => Effect.succeed(confirmAll(entries)),
        withdraw: () => Effect.void,
      }),
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
};

test("a certificate sealed under its own DEK opens through the KEK, and a tampered wrapped DEK does not", async () => {
  const kek = generateKey();
  const issued = await issueUnder(kek);
  const opened = await Effect.runPromise(openIssuedCertificate(kek, issued));
  expect(opened.certificatePem).toContain("BEGIN CERTIFICATE");
  expect(opened.keyPem).toContain("PRIVATE KEY");

  const ciphertext = issued.wrappedDek.ciphertext;
  const tampered = {
    ...issued,
    wrappedDek: {
      ...issued.wrappedDek,
      ciphertext: `${ciphertext[0] === "A" ? "B" : "A"}${ciphertext.slice(1)}`,
    },
  };
  const failure = await Effect.runPromise(Effect.flip(openIssuedCertificate(kek, tampered)));
  expect(failure._tag).toBe("AcmeFailure");
  expect(failure.cause).not.toContain("PRIVATE KEY");
});

test("a stored certificate does not open under another KEK", async () => {
  const issued = await issueUnder(generateKey());
  const failure = await Effect.runPromise(
    Effect.flip(openIssuedCertificate(generateKey(), issued)),
  );
  expect(failure._tag).toBe("AcmeFailure");
});

// Found on OrbStack (spec auto-subdomain): a second order within the validation's lifetime gets back authorizations already
// valid, and answering their challenge again is refused by the server. A valid authorization needs no challenge (RFC 8555
// section 7.5): nothing is presented or answered, and the order is finalized.
test("an authorization that is already valid is neither presented nor answered", async () => {
  const certificatePem = await selfSignedPem(future);
  const gateway = fakeGateway({
    challengeTypes: ["dns-01"],
    certificatePem,
    validAuthorizations: true,
  });
  const presented: string[] = [];
  const issued = await Effect.runPromise(
    issueCertificate({
      identifiers: ["*.apps.example.com"],
      kek: generateKey(),
      binding: "tls:*.apps.example.com",
      version: 1,
      presenter: {
        challengeType: "dns-01",
        present: (item) => Effect.sync(() => void presented.push(item.identifier)),
        withdraw: () => Effect.void,
      },
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
  expect(presented).toEqual([]);
  expect(gateway.validated).toEqual([]);
  expect(issued.names).toEqual(["*.apps.example.com"]);
});
