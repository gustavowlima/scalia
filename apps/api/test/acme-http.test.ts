import { expect, test } from "bun:test";
import * as x509 from "@peculiar/x509";
import { Effect, Schedule } from "effect";
import { AcmeFailure, accountThumbprint } from "@/domains/acme";
import { acmeHttpGateway, generateAccountKeyPem } from "@/domains/acme-http";
import { selfSignedPem } from "./support/acme-fakes";

// A fake RFC 8555 server behind the transport the client accepts. It checks every JWS it receives (signature under
// the account key, the URL in the protected header, a nonce it issued and has not yet seen), so a client that sends
// a bad request fails here rather than against a real CA.
const DIR = "https://acme.test/directory";
const NEW_NONCE = "https://acme.test/new-nonce";
const NEW_ACCOUNT = "https://acme.test/new-account";
const NEW_ORDER = "https://acme.test/new-order";
const ACCOUNT = "https://acme.test/acct/1";
const ORDER = "https://acme.test/order/1";
const AUTHZ = "https://acme.test/authz/1";
const CHALLENGE = "https://acme.test/chal/1";
const FINALIZE = "https://acme.test/order/1/finalize";
const CERT = "https://acme.test/cert/1";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

type JwkMember = Record<string, string>;

const fakeAcme = (options: {
  readonly certificatePem: string;
  readonly challengeFails?: boolean;
  readonly stuck?: boolean;
  // A challenge the authorization offers besides dns-01, as the server may send it, with no token field.
  readonly extraChallenge?: Record<string, unknown>;
}) => {
  const issued = new Set<string>();
  let counter = 0;
  const freshNonce = () => {
    const nonce = `nonce-${++counter}`;
    issued.add(nonce);
    return nonce;
  };
  let accountKey: CryptoKey | undefined;
  let newOrderAttempts = 0;
  let challengeTouched = false;
  let finalized = false;
  let finalizePolls = 0;
  const signedRequests: string[] = [];
  let csrReceived = "";

  const transport = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === DIR)
      return json({ newNonce: NEW_NONCE, newAccount: NEW_ACCOUNT, newOrder: NEW_ORDER });
    if (url === NEW_NONCE)
      return new Response(null, { status: 200, headers: { "replay-nonce": freshNonce() } });
    if (method !== "POST") return new Response("unexpected", { status: 404 });

    const envelope = JSON.parse(String(init?.body)) as {
      protected: string;
      payload: string;
      signature: string;
    };
    const header = JSON.parse(Buffer.from(envelope.protected, "base64url").toString()) as {
      alg: string;
      nonce: string;
      url: string;
      jwk?: JwkMember;
      kid?: string;
    };
    if (header.alg !== "ES256")
      return json({ type: "urn:ietf:params:acme:error:badSignatureAlgorithm" }, 400);
    if (header.url !== url)
      return json({ type: "urn:ietf:params:acme:error:unauthorized", detail: "url mismatch" }, 403);
    if (header.jwk !== undefined)
      accountKey = await crypto.subtle.importKey(
        "jwk",
        header.jwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
    if (accountKey === undefined)
      return json({ type: "urn:ietf:params:acme:error:accountDoesNotExist" }, 400);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      accountKey,
      Buffer.from(envelope.signature, "base64url"),
      new TextEncoder().encode(`${envelope.protected}.${envelope.payload}`),
    );
    if (!valid)
      return json(
        { type: "urn:ietf:params:acme:error:unauthorized", detail: "bad signature" },
        403,
      );
    if (!issued.has(header.nonce) || header.nonce === "used")
      return json({ type: "urn:ietf:params:acme:error:badNonce" }, 400, {
        "replay-nonce": freshNonce(),
      });
    issued.delete(header.nonce);
    signedRequests.push(url);
    const payload =
      envelope.payload === ""
        ? null
        : (JSON.parse(Buffer.from(envelope.payload, "base64url").toString()) as unknown);
    const nonceHeader = { "replay-nonce": freshNonce() };

    if (url === NEW_ACCOUNT)
      return json({ status: "valid" }, 201, { location: ACCOUNT, ...nonceHeader });
    if (header.kid !== ACCOUNT)
      return json({ type: "urn:ietf:params:acme:error:accountDoesNotExist" }, 400, nonceHeader);
    if (url === NEW_ORDER) {
      newOrderAttempts += 1;
      // The first attempt is refused for its nonce, as a real CA does after a restart or a stale nonce.
      if (newOrderAttempts === 1)
        return json({ type: "urn:ietf:params:acme:error:badNonce" }, 400, {
          "replay-nonce": freshNonce(),
        });
      return json(
        {
          status: "pending",
          identifiers: [{ type: "dns", value: "*.apps.example.com" }],
          authorizations: [AUTHZ],
          finalize: FINALIZE,
        },
        201,
        { location: ORDER, ...nonceHeader },
      );
    }
    if (url === AUTHZ)
      return json(
        {
          identifier: { type: "dns", value: "apps.example.com" },
          status: "pending",
          challenges: [
            { type: "dns-01", url: CHALLENGE, token: "TOKEN".padEnd(43, "x"), status: "pending" },
            ...(options.extraChallenge === undefined ? [] : [options.extraChallenge]),
          ],
        },
        200,
        nonceHeader,
      );
    if (url === CHALLENGE) {
      if (payload !== null) {
        challengeTouched = true;
        return json({ type: "dns-01", url: CHALLENGE, status: "processing" }, 200, nonceHeader);
      }
      if (options.stuck)
        return json({ type: "dns-01", url: CHALLENGE, status: "processing" }, 200, nonceHeader);
      return options.challengeFails
        ? json(
            {
              type: "dns-01",
              url: CHALLENGE,
              status: "invalid",
              error: { type: "urn:ietf:params:acme:error:dns", detail: "no TXT" },
            },
            200,
            nonceHeader,
          )
        : json({ type: "dns-01", url: CHALLENGE, status: "valid" }, 200, nonceHeader);
    }
    if (url === FINALIZE) {
      csrReceived = String((payload as { csr?: unknown } | null)?.csr ?? "");
      finalized = true;
      return json(
        { status: "processing", identifiers: [], authorizations: [AUTHZ], finalize: FINALIZE },
        200,
        { location: ORDER, ...nonceHeader },
      );
    }
    if (url === ORDER) {
      finalizePolls += 1;
      if (!finalized)
        return json(
          { status: "pending", identifiers: [], authorizations: [AUTHZ], finalize: FINALIZE },
          200,
          nonceHeader,
        );
      if (finalizePolls < 2)
        return json(
          { status: "processing", identifiers: [], authorizations: [AUTHZ], finalize: FINALIZE },
          200,
          nonceHeader,
        );
      return json(
        {
          status: "valid",
          identifiers: [],
          authorizations: [AUTHZ],
          finalize: FINALIZE,
          certificate: CERT,
        },
        200,
        nonceHeader,
      );
    }
    if (url === CERT) {
      const accept = new Headers(init?.headers).get("accept");
      if (accept !== "application/pem-certificate-chain")
        return json({ type: "urn:ietf:params:acme:error:malformed" }, 400, nonceHeader);
      return new Response(options.certificatePem, {
        status: 200,
        headers: { "content-type": "application/pem-certificate-chain", ...nonceHeader },
      });
    }
    return json({ type: "urn:ietf:params:acme:error:malformed" }, 400, nonceHeader);
  }) as typeof fetch;

  return {
    transport,
    stats: () => ({
      newOrderAttempts,
      challengeTouched,
      finalizePolls,
      signedRequests,
      csrReceived,
    }),
  };
};

const noWait = Schedule.recurs(5);

test("a full order runs over signed requests, retries a bad nonce once, and returns the certificate", async () => {
  const certificatePem = await selfSignedPem(new Date(Date.now() + 86_400_000 * 90));
  const server = fakeAcme({ certificatePem });
  const accountKeyPem = await generateAccountKeyPem();
  const gateway = await Effect.runPromise(
    acmeHttpGateway({
      directoryUrl: DIR,
      accountKeyPem,
      transport: server.transport,
      poll: noWait,
    }),
  );
  const order = await Effect.runPromise(gateway.newOrder(["*.apps.example.com"]));
  const [authorization] = await Effect.runPromise(gateway.authorizations(order));
  const challenge = authorization?.challenges[0];
  if (challenge === undefined) throw new Error("no challenge");
  expect(await Effect.runPromise(gateway.keyAuthorization(challenge))).toBe(
    `${challenge.token}.${accountThumbprint(accountKeyPem)}`,
  );
  await Effect.runPromise(gateway.completeAndValidate(challenge));
  const { keyPem, csrPem } = await Effect.runPromise(gateway.newKeyAndCsr(["*.apps.example.com"]));
  const finished = await Effect.runPromise(gateway.finalize(order, csrPem));
  const pem = await Effect.runPromise(gateway.certificate(finished));

  expect(pem).toBe(certificatePem);
  expect(keyPem).toContain("BEGIN PRIVATE KEY");
  const csr = new x509.Pkcs10CertificateRequest(csrPem);
  expect(csr.subject).toContain("*.apps.example.com");
  const stats = server.stats();
  expect(stats.challengeTouched).toBe(true);
  expect(stats.finalizePolls).toBeGreaterThanOrEqual(2);
  // Every request after registration is signed with the kid, and the server accepted each signature and nonce.
  expect(stats.signedRequests[0]).toBe(NEW_ACCOUNT);
  expect(stats.signedRequests).toContain(NEW_ORDER);
  // The refused first attempt was retried once with the nonce the refusal carried.
  expect(stats.newOrderAttempts).toBe(2);
  expect(Buffer.from(stats.csrReceived, "base64url").length).toBeGreaterThan(0);
});

test("a challenge the server marks invalid fails with AcmeFailure", async () => {
  const server = fakeAcme({ certificatePem: "", challengeFails: true });
  const gateway = await Effect.runPromise(
    acmeHttpGateway({
      directoryUrl: DIR,
      accountKeyPem: await generateAccountKeyPem(),
      transport: server.transport,
      poll: noWait,
    }),
  );
  const order = await Effect.runPromise(gateway.newOrder(["*.apps.example.com"]));
  const [authorization] = await Effect.runPromise(gateway.authorizations(order));
  const challenge = authorization?.challenges[0];
  if (challenge === undefined) throw new Error("no challenge");
  const error = await Effect.runPromise(Effect.flip(gateway.completeAndValidate(challenge)));
  expect(error).toBeInstanceOf(AcmeFailure);
});

test("a challenge that never settles stops after the poll schedule, with AcmeFailure", async () => {
  const server = fakeAcme({ certificatePem: "", stuck: true });
  const gateway = await Effect.runPromise(
    acmeHttpGateway({
      directoryUrl: DIR,
      accountKeyPem: await generateAccountKeyPem(),
      transport: server.transport,
      poll: Schedule.recurs(2),
    }),
  );
  const order = await Effect.runPromise(gateway.newOrder(["*.apps.example.com"]));
  const [authorization] = await Effect.runPromise(gateway.authorizations(order));
  const challenge = authorization?.challenges[0];
  if (challenge === undefined) throw new Error("no challenge");
  const error = await Effect.runPromise(Effect.flip(gateway.completeAndValidate(challenge)));
  expect(error).toBeInstanceOf(AcmeFailure);
  expect(error.cause).toContain("did not reach valid");
});

// Bug (assessed 2026-11-28, sc004 run): the authorization parser required a token on every challenge the server offers, so an
// authorization that lists a challenge without one (a type this panel never uses) failed as a whole, before the HTTP-01 check ran.
// The token is read where a challenge needs it (the plan refuses a token that is not 43 characters); the others are kept as they are.
test("an authorization that lists a challenge without a token is still read, and keeps its usable challenge", async () => {
  const server = fakeAcme({
    certificatePem: "",
    extraChallenge: { type: "tls-alpn-01", url: "https://acme.test/chal/alpn", status: "pending" },
  });
  const gateway = await Effect.runPromise(
    acmeHttpGateway({
      directoryUrl: DIR,
      accountKeyPem: await generateAccountKeyPem(),
      transport: server.transport,
      poll: noWait,
    }),
  );
  const order = await Effect.runPromise(gateway.newOrder(["*.apps.example.com"]));
  const [authorization] = await Effect.runPromise(gateway.authorizations(order));
  expect(authorization?.challenges.map((challenge) => challenge.type)).toEqual([
    "dns-01",
    "tls-alpn-01",
  ]);
  expect(authorization?.challenges[0]?.token).toBe("TOKEN".padEnd(43, "x"));
});
