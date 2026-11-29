import "reflect-metadata";
import { createPublicKey } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { Effect, Layer, Schedule, Schema } from "effect";
import type { AcmeAuthorization, AcmeChallenge, AcmeGatewayShape, AcmeOrder } from "@/domains/acme";
import { AcmeFailure, AcmeGateway, accountThumbprint, onHost } from "@/domains/acme";

// RFC 8555 client for the AcmeGateway port. The protocol is small: a signed POST per request (JWS, ES256, WebCrypto),
// a nonce from each response, and the objects the flow reads. There is no ACME library on purpose: acme-client
// pulls in @peculiar/x509 1.x, whose ASN.1 schema registry clashes with the 3.x copy the PKI code uses in the same
// process. The CSR is built with the 3.x copy, and the signing is WebCrypto.

// A poll that has not reached its final state. Only this error is retried by the poll schedule.
class StillPending extends Schema.TaggedError<StillPending>()("StillPending", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

// Production polls every 2 seconds for up to a minute. Tests pass a schedule with no delay.
export const DEFAULT_ACME_POLL: Schedule.Schedule<unknown> = Schedule.spaced("2 seconds").pipe(
  Schedule.upTo({ times: 30 }),
);

export type AcmeHttpOptions = {
  readonly directoryUrl: string;
  readonly accountKeyPem: string;
  readonly contactEmail?: string;
  readonly poll?: Schedule.Schedule<unknown>;
  // Injected by tests; production uses the global fetch.
  readonly transport?: typeof fetch;
};

const BAD_NONCE = "urn:ietf:params:acme:error:badNonce";
const NONCE_RETRIES = 2;

const b64url = (data: string | Uint8Array): string =>
  Buffer.from(typeof data === "string" ? new TextEncoder().encode(data) : data).toString(
    "base64url",
  );

const pemBlock = (label: string, der: ArrayBuffer): string =>
  `-----BEGIN ${label}-----\n${
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g)
      ?.join("\n") ?? ""
  }\n-----END ${label}-----\n`;

// A fresh P-256 account key, PKCS#8 PEM. The caller seals it before storing it.
export const generateAccountKeyPem = async (): Promise<string> => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  return pemBlock("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", pair.privateKey));
};

const importAccountKey = (pem: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );

// Field readers for server objects. A missing or mistyped field is a protocol failure, never a silent default.
const field = (object: unknown, name: string): unknown =>
  typeof object === "object" && object !== null ? Reflect.get(object, name) : undefined;

const str = (object: unknown, name: string): string => {
  const value = field(object, name);
  if (typeof value !== "string") throw new Error(`the server response has no string "${name}"`);
  return value;
};

const arr = (object: unknown, name: string): ReadonlyArray<unknown> => {
  const value = field(object, name);
  if (!Array.isArray(value)) throw new Error(`the server response has no list "${name}"`);
  return value;
};

const parseIdentifier = (value: unknown) => ({
  type: str(value, "type"),
  value: str(value, "value"),
});

// A challenge the panel does not use may come without a token: it is kept with an empty one, and the plan refuses a token that
// is not 43 characters when the HTTP-01 challenge is the one presented (domains/acme.ts planHttp01Challenge).
const parseChallenge = (value: unknown): AcmeChallenge => {
  const token = field(value, "token");
  return {
    type: str(value, "type"),
    url: str(value, "url"),
    token: typeof token === "string" ? token : "",
    status: str(value, "status"),
  };
};

const parseAuthorization = (url: string, value: unknown): AcmeAuthorization => ({
  url,
  identifier: parseIdentifier(field(value, "identifier")),
  status: str(value, "status"),
  challenges: arr(value, "challenges").map(parseChallenge),
});

const parseOrder = (url: string, value: unknown): AcmeOrder => {
  const certificate = field(value, "certificate");
  return {
    url,
    status: str(value, "status"),
    identifiers: arr(value, "identifiers").map(parseIdentifier),
    authorizations: arr(value, "authorizations").map((item) => {
      if (typeof item !== "string") throw new Error("an authorization URL is not a string");
      return item;
    }),
    finalize: str(value, "finalize"),
    ...(typeof certificate === "string" ? { certificate } : {}),
  };
};

const requireHeader = (response: Response, name: string): string => {
  const value = response.headers.get(name);
  if (value === null) throw new Error(`the server response has no ${name} header`);
  return value;
};

export const acmeHttpGateway = (
  options: AcmeHttpOptions,
): Effect.Effect<AcmeGatewayShape, AcmeFailure> =>
  Effect.gen(function* () {
    const transport = options.transport ?? fetch;
    const poll = options.poll ?? DEFAULT_ACME_POLL;
    const thumbprint = accountThumbprint(options.accountKeyPem);
    const { crv, kty, x, y } = createPublicKey(options.accountKeyPem).export({ format: "jwk" });
    const publicJwk = { crv, kty, x, y };
    const key = yield* onHost(() => importAccountKey(options.accountKeyPem), "account key import");
    // Protocol state: the directory, the last nonce, and the account URL (the kid) once registered.
    type Directory = {
      readonly newNonce: string;
      readonly newAccount: string;
      readonly newOrder: string;
    };
    const state: { directory?: Directory; nonce?: string | undefined; kid?: string | undefined } =
      {};

    const directory = async (): Promise<Directory> => {
      if (state.directory !== undefined) return state.directory;
      const body: unknown = await (await transport(options.directoryUrl)).json();
      const loaded: Directory = {
        newNonce: str(body, "newNonce"),
        newAccount: str(body, "newAccount"),
        newOrder: str(body, "newOrder"),
      };
      state.directory = loaded;
      return loaded;
    };

    const freshNonce = async (): Promise<string> => {
      const response = await transport((await directory()).newNonce, { method: "HEAD" });
      return requireHeader(response, "replay-nonce");
    };

    // A signed POST (payload) or POST-as-GET (payload null, RFC 8555 section 6.3). A badNonce is retried with the new nonce.
    const post = async (
      url: string,
      payload: unknown,
      accept?: string,
      retries = NONCE_RETRIES,
    ): Promise<Response> => {
      const nonce = state.nonce ?? (await freshNonce());
      state.nonce = undefined;
      const header = {
        alg: "ES256",
        nonce,
        url,
        ...(state.kid === undefined ? { jwk: publicJwk } : { kid: state.kid }),
      };
      const protectedB64 = b64url(JSON.stringify(header));
      const payloadB64 = payload === null ? "" : b64url(JSON.stringify(payload));
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        new TextEncoder().encode(`${protectedB64}.${payloadB64}`),
      );
      const response = await transport(url, {
        method: "POST",
        headers: {
          "content-type": "application/jose+json",
          ...(accept === undefined ? {} : { accept }),
        },
        body: JSON.stringify({
          protected: protectedB64,
          payload: payloadB64,
          signature: b64url(new Uint8Array(signature)),
        }),
      });
      state.nonce = response.headers.get("replay-nonce") ?? undefined;
      if (response.ok) return response;
      const problem: unknown = await response.json().catch(() => ({}));
      const type = field(problem, "type");
      if (type === BAD_NONCE && retries > 0) return post(url, payload, accept, retries - 1);
      const detail = field(problem, "detail");
      throw new Error(
        `${response.status} ${String(type ?? "error")}: ${String(detail ?? response.statusText)}`,
      );
    };

    yield* onHost(async () => {
      const response = await post((await directory()).newAccount, {
        termsOfServiceAgreed: true,
        contact: options.contactEmail === undefined ? [] : [`mailto:${options.contactEmail}`],
      });
      state.kid = requireHeader(response, "location");
    }, "account registration");

    // Polls a URL with a POST-as-GET until its status is final. Only "pending" states are retried.
    const awaitFinal = <A>(
      url: string,
      parse: (value: unknown) => A,
      statusOf: (value: A) => string,
      done: string,
      failed: string,
    ): Effect.Effect<A, AcmeFailure> =>
      Effect.gen(function* () {
        const value = yield* onHost(
          async () => parse(await (await post(url, null)).json()),
          `poll ${url}`,
        );
        const status = statusOf(value);
        if (status === failed)
          return yield* Effect.fail(
            new AcmeFailure({
              cause: `${url} ended as ${failed}`,
              fix: "Check the DNS or HTTP proof and order a new certificate",
            }),
          );
        if (status !== done)
          return yield* Effect.fail(
            new StillPending({ cause: `${url} is ${status}`, fix: "Keep polling" }),
          );
        return value;
      }).pipe(
        Effect.retry({ schedule: poll, while: (error) => error._tag === "StillPending" }),
        Effect.catchTag("StillPending", () =>
          Effect.fail(
            new AcmeFailure({
              cause: `${url} did not reach ${done} in time`,
              fix: "Check the proof is served or visible, then order again",
            }),
          ),
        ),
      );

    const gateway: AcmeGatewayShape = {
      newOrder: (identifiers) =>
        onHost(async () => {
          const response = await post((await directory()).newOrder, {
            identifiers: identifiers.map((value) => ({ type: "dns", value })),
          });
          return parseOrder(requireHeader(response, "location"), await response.json());
        }, "new order"),
      authorizations: (order) =>
        Effect.forEach(order.authorizations, (url) =>
          onHost(
            async () => parseAuthorization(url, await (await post(url, null)).json()),
            `authorization ${url}`,
          ),
        ),
      keyAuthorization: (challenge) => Effect.succeed(`${challenge.token}.${thumbprint}`),
      completeAndValidate: (challenge) =>
        Effect.gen(function* () {
          yield* onHost(() => post(challenge.url, {}), `challenge response ${challenge.url}`);
          yield* awaitFinal(
            challenge.url,
            (value) => str(value, "status"),
            (status) => status,
            "valid",
            "invalid",
          );
        }),
      newKeyAndCsr: (names) =>
        onHost(async () => {
          const pair = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
          );
          const keyPem = pemBlock(
            "PRIVATE KEY",
            await crypto.subtle.exportKey("pkcs8", pair.privateKey),
          );
          const csr = await x509.Pkcs10CertificateRequestGenerator.create({
            name: `CN=${names[0] ?? ""}`,
            keys: pair,
            signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
            extensions: [
              new x509.SubjectAlternativeNameExtension(
                names.map((value) => ({ type: "dns", value })),
              ),
            ],
          });
          return { keyPem, csrPem: csr.toString("pem") };
        }, "CSR"),
      // The server may still be processing after finalize, so the order is polled until it is valid.
      finalize: (order, csrPem) =>
        Effect.gen(function* () {
          const csrDer = yield* Effect.try({
            try: () => new x509.Pkcs10CertificateRequest(csrPem).rawData,
            catch: () =>
              new AcmeFailure({
                cause: "the CSR is not a valid PKCS#10 request",
                fix: "Build the CSR again",
              }),
          });
          yield* onHost(
            () => post(order.finalize, { csr: b64url(new Uint8Array(csrDer)) }),
            "finalize",
          );
          return yield* awaitFinal(
            order.url,
            (value) => parseOrder(order.url, value),
            (value) => value.status,
            "valid",
            "invalid",
          );
        }),
      certificate: (order) => {
        const url = order.certificate;
        if (url === undefined)
          return Effect.fail(
            new AcmeFailure({
              cause: "the order has no certificate yet",
              fix: "Finalize the order first",
            }),
          );
        return onHost(
          async () => (await post(url, null, "application/pem-certificate-chain")).text(),
          "certificate download",
        );
      },
    };
    return gateway;
  });

export const AcmeHttpLayer = (options: AcmeHttpOptions) =>
  Layer.effect(AcmeGateway, acmeHttpGateway(options));
