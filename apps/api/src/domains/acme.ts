import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import { Conflict, ValidationError } from "@scalia/contracts";
import type { DeliverableSecret } from "@scalia/delivery";
import { versionAad } from "@scalia/delivery";
import { canPresentChallenge, type DomainStatus } from "@scalia/domain";
import { Context, Effect, Schema } from "effect";
import type { KeyBytes, Sealed } from "@/crypto/envelope";
import { generateKey, open, seal, unwrapDek, wrapDek } from "@/crypto/envelope";
import { validateCustomHost } from "@/domains/custom";

// ACME issuance (T083, ADR-025). The panel is the only ACME client: edges never request a certificate.
// planHttp01Challenge is pure: it returns the desired-state entries the panel publishes to every healthy edge.
// issueCertificate is the Effect program for one order: it presents each challenge through a caller-supplied
// presenter, asks the ACME server to validate, finalizes with a fresh key, and seals the result for storage and
// delivery. The protocol is spoken by acme-http.ts (RFC 8555 over fetch); this file knows only the AcmeGateway port.

export type DomainStatusName = keyof typeof DomainStatus;

export type Edge = { readonly id: string; readonly healthy: boolean };

export type Http01Input = {
  readonly host: string;
  readonly token: string;
  // SHA-256 thumbprint of the ACME account key (RFC 7638), base64url. It completes the key authorization.
  readonly accountThumbprint: string;
  readonly status: DomainStatusName;
  readonly edges: ReadonlyArray<Edge>;
};

export type ChallengeEntry = {
  readonly kind: "acme-http-01";
  readonly edgeId: string;
  readonly host: string;
  readonly path: string;
  readonly token: string;
  readonly keyAuthorization: string;
};

// A base64url SHA-256 digest or ACME token: 32 bytes encode to 43 characters with no padding.
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;

// The plan takes no organization: the caller decides which domain it plans for. The renewal job is a system job and
// selects every custom domain on purpose (pg-domain-store.ts issuedCertificates). First issuance has no RPC yet, so no
// organization check is reachable from a client today; the RPC that adds it must check the domain's organization here.
export const planHttp01Challenge = (input: Http01Input): ReadonlyArray<ChallengeEntry> => {
  const host = validateCustomHost(input.host);
  if (!host.ok) throw new ValidationError({ field: "host", cause: host.cause, fix: host.fix });

  if (!canPresentChallenge(input.status))
    throw new Conflict({
      cause: `domain "${host.value}" has status "${input.status}", the challenge needs "issuing" (first issuance) or "renewing" (renewal)`,
      fix: "Verify the TXT record with domain.verify before issuing a certificate; a renewal starts from an active domain",
    });

  if (!BASE64URL_43.test(input.token))
    throw new ValidationError({
      field: "token",
      cause: `token is ${input.token.length} characters or contains characters outside base64url`,
      fix: "Send the 43-character base64url token that the ACME server issued for this order",
    });

  if (!BASE64URL_43.test(input.accountThumbprint))
    throw new ValidationError({
      field: "accountThumbprint",
      cause: "account thumbprint is not a 43-character base64url SHA-256 digest",
      fix: "Send the RFC 7638 thumbprint of the ACME account key",
    });

  if (input.edges.length === 0)
    throw new ValidationError({
      field: "edges",
      cause: "the edge list is empty, so there is nowhere to publish the challenge",
      fix: "Register at least one edge before issuing a certificate",
    });

  const ids = new Set(input.edges.map((edge) => edge.id));
  if (ids.size !== input.edges.length)
    throw new ValidationError({
      field: "edges",
      cause: "the edge list names the same edge more than once",
      fix: "Send each edge once, by its id",
    });

  const healthy = input.edges.filter((edge) => edge.healthy);
  if (healthy.length === 0)
    throw new Conflict({
      cause: "no edge is healthy, so the challenge would reach no edge",
      fix: "Wait for an edge to report healthy, then plan the challenge again",
    });

  const path = `/.well-known/acme-challenge/${input.token}`;
  const keyAuthorization = `${input.token}.${input.accountThumbprint}`;
  return healthy.map((edge) => ({
    kind: "acme-http-01",
    edgeId: edge.id,
    host: host.value,
    path,
    token: input.token,
    keyAuthorization,
  }));
};

// ---------------------------------------------------------------------------------------------------------------
// Issuance. The port, the one Promise boundary, and the flow.

export class AcmeFailure extends Schema.TaggedError<AcmeFailure>()("AcmeFailure", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

// The only place a Promise-based call is awaited in this module. Gateway calls and sealing both go through it.
// The raw error is logged here, on the server; the failure that leaves this module names only the step.
export const onHost = <A>(call: () => Promise<A>, what: string): Effect.Effect<A, AcmeFailure> =>
  Effect.tryPromise({ try: call, catch: (error) => error }).pipe(
    Effect.catch((error) =>
      Effect.logError(`${what} failed`, error).pipe(
        Effect.andThen(
          Effect.fail(
            new AcmeFailure({
              cause: `${what} failed`,
              fix: "Check the ACME directory URL and that the domain resolves and serves the challenge, then retry",
            }),
          ),
        ),
      ),
    ),
  );

// RFC 7638 thumbprint of the account key (EC P-256): the required members in lexicographic order.
export const accountThumbprint = (accountKeyPem: string): string => {
  const jwk = createPublicKey(accountKeyPem).export({ format: "jwk" });
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || jwk.x === undefined || jwk.y === undefined)
    throw new ValidationError({
      field: "accountKey",
      cause: "the ACME account key is not an EC P-256 key",
      fix: "Generate the account key as ECDSA P-256",
    });
  return createHash("sha256")
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest("base64url");
};

// RFC 8555 section 8.4: the DNS-01 TXT value is the base64url SHA-256 of the key authorization.
export const dns01Value = (keyAuthorization: string): string =>
  createHash("sha256").update(keyAuthorization).digest("base64url");

export const certificateNotAfter = (certificatePem: string): Date =>
  new Date(new X509Certificate(certificatePem).validTo);

// The ACME objects the flow reads. They mirror RFC 8555 section 7.1 and carry the URL each object is fetched or
// acted on by.
export type AcmeIdentifier = { readonly type: string; readonly value: string };
export type AcmeChallenge = {
  readonly type: string;
  readonly url: string;
  readonly token: string;
  readonly status: string;
};
export type AcmeAuthorization = {
  readonly url: string;
  readonly identifier: AcmeIdentifier;
  readonly status: string;
  readonly challenges: ReadonlyArray<AcmeChallenge>;
};
export type AcmeOrder = {
  readonly url: string;
  readonly status: string;
  readonly identifiers: ReadonlyArray<AcmeIdentifier>;
  readonly authorizations: ReadonlyArray<string>;
  readonly finalize: string;
  readonly certificate?: string;
};

export type AcmeGatewayShape = {
  readonly newOrder: (identifiers: ReadonlyArray<string>) => Effect.Effect<AcmeOrder, AcmeFailure>;
  readonly authorizations: (
    order: AcmeOrder,
  ) => Effect.Effect<ReadonlyArray<AcmeAuthorization>, AcmeFailure>;
  readonly keyAuthorization: (challenge: AcmeChallenge) => Effect.Effect<string, AcmeFailure>;
  // Asks the ACME server to check the challenge, then polls until it is valid or fails.
  readonly completeAndValidate: (challenge: AcmeChallenge) => Effect.Effect<void, AcmeFailure>;
  // A new EC P-256 key (PKCS#8 PEM) and a CSR for the names.
  readonly newKeyAndCsr: (
    names: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly keyPem: string; readonly csrPem: string }, AcmeFailure>;
  readonly finalize: (order: AcmeOrder, csrPem: string) => Effect.Effect<AcmeOrder, AcmeFailure>;
  readonly certificate: (order: AcmeOrder) => Effect.Effect<string, AcmeFailure>;
};

export class AcmeGateway extends Context.Service<AcmeGateway, AcmeGatewayShape>()(
  "api/domains/AcmeGateway",
) {}

// What the flow hands to the presenter: the identifier, its challenge and the key authorization for it.
export type Presented = {
  readonly identifier: string;
  readonly challenge: AcmeChallenge;
  readonly keyAuthorization: string;
};

// present publishes the proof and returns once it is visible to the ACME server; withdraw removes it again.
export type Presenter<E> = {
  readonly challengeType: "http-01" | "dns-01";
  readonly present: (presented: Presented) => Effect.Effect<void, E>;
  readonly withdraw: (presented: Presented) => Effect.Effect<void, E>;
};

// The sealed form of an issued certificate (ADR-019 envelope). Each certificate gets its own data key (DEK): the items
// are sealed under the DEK with the version AAD of the delivery protocol, and the DEK is wrapped under the KEK. Only
// the wrapped DEK is stored, never the DEK itself, so a row cannot be opened without the KEK. The items are the shape
// deliverToVm takes, so the same record is stored and later delivered to edges without re-sealing.
export type IssuedCertificate = {
  readonly names: ReadonlyArray<string>;
  readonly certificatePem: string;
  readonly notAfter: Date;
  readonly wrappedDek: Sealed;
  readonly items: ReadonlyArray<DeliverableSecret>;
};

export type IssueInput<E> = {
  readonly identifiers: ReadonlyArray<string>;
  readonly presenter: Presenter<E>;
  // The KEK wraps the certificate's own DEK; the DEK seals the certificate. The KEK is never used to seal data directly.
  readonly kek: KeyBytes;
  readonly binding: string;
  readonly version: number;
};

// Sealing is Promise-based WebCrypto, so it goes through the same boundary as the ACME calls.
const sealItem = (
  dek: KeyBytes,
  name: string,
  version: number,
  binding: string,
  plain: string,
): Effect.Effect<DeliverableSecret, AcmeFailure> =>
  onHost(async (): Promise<DeliverableSecret> => {
    const sealed: Sealed = await seal(
      dek,
      new TextEncoder().encode(plain),
      versionAad(binding, version),
    );
    return { name, version, binding, sealed };
  }, `sealing ${name}`);

export const issueCertificate = <E>(
  input: IssueInput<E>,
): Effect.Effect<IssuedCertificate, AcmeFailure | E | Conflict, AcmeGateway> =>
  Effect.gen(function* () {
    const gateway = yield* AcmeGateway;
    const order = yield* gateway.newOrder(input.identifiers);
    const authorizations = yield* gateway.authorizations(order);
    const presented: Presented[] = [];
    const { presenter } = input;
    // A fresh DEK per certificate: no key is reused across issuances, and the KEK only wraps it.
    const dek = yield* Effect.sync(generateKey);
    const wrappedDek = yield* onHost(() => wrapDek(input.kek, dek), "wrapping the certificate key");

    const run = Effect.gen(function* () {
      for (const authorization of authorizations) {
        // A valid authorization (the server reuses a recent validation) needs no challenge, and answering it again is refused
        // (RFC 8555 section 7.5; bug acme-valid-authorization).
        if (authorization.status === "valid") continue;
        const challenge = authorization.challenges.find(
          (candidate) => candidate.type === presenter.challengeType,
        );
        if (challenge === undefined)
          return yield* Effect.fail(
            new Conflict({
              cause: `the ACME server offers no ${presenter.challengeType} challenge for ${authorization.identifier.value}`,
              fix: "Order the certificate with the challenge type the server offers for this name",
            }),
          );
        const item: Presented = {
          identifier: authorization.identifier.value,
          challenge,
          keyAuthorization: yield* gateway.keyAuthorization(challenge),
        };
        // Recorded before presenting: a proof that fails halfway may already be partly published, and must be withdrawn.
        presented.push(item);
        yield* presenter.present(item);
      }
      for (const item of presented) yield* gateway.completeAndValidate(item.challenge);

      const { keyPem, csrPem } = yield* gateway.newKeyAndCsr(input.identifiers);
      const finished = yield* gateway.finalize(order, csrPem);
      const certificatePem = yield* gateway.certificate(finished);
      const primary = input.identifiers[0] ?? "";
      const items = [
        yield* sealItem(
          dek,
          `tls-cert:${primary}`,
          input.version,
          `tls-cert:${primary}`,
          certificatePem,
        ),
        yield* sealItem(dek, `tls-key:${primary}`, input.version, `tls-key:${primary}`, keyPem),
      ];
      return {
        names: [...input.identifiers],
        certificatePem,
        notAfter: certificateNotAfter(certificatePem),
        wrappedDek,
        items,
      };
    });

    // Every presented proof is withdrawn, whether the order succeeded or failed. A withdraw that fails leaves a stale
    // proof, which the next order replaces and the ACME server ignores; the order's own outcome is what the caller sees.
    return yield* run.pipe(
      Effect.ensuring(
        Effect.forEach(presented, (item) => presenter.withdraw(item).pipe(Effect.ignore), {
          discard: true,
        }),
      ),
    );
  });

// Reads a stored certificate back (ADR-019): the DEK is unwrapped under the KEK first, then each item is opened under it
// with its version AAD. A wrapped DEK altered in the row, or opened with another KEK, fails the GCM check here.
// Returns the PEM of the certificate and of its private key; the key is returned to the caller and never logged.
export const openIssuedCertificate = (
  kek: KeyBytes,
  issued: Pick<IssuedCertificate, "names" | "wrappedDek" | "items">,
): Effect.Effect<{ readonly certificatePem: string; readonly keyPem: string }, AcmeFailure> =>
  Effect.gen(function* () {
    // names[0] is the primary name: issueCertificate names its items after it, and names is never empty.
    const primary = issued.names[0] ?? "";
    const certItem = issued.items.find((item) => item.name === `tls-cert:${primary}`);
    const keyItem = issued.items.find((item) => item.name === `tls-key:${primary}`);
    if (certItem === undefined || keyItem === undefined)
      return yield* new AcmeFailure({
        cause: `the stored certificate for ${primary} has no sealed certificate or key`,
        fix: "Renew the certificate so the domain stores a complete sealed certificate",
      });
    const dek = yield* onHost(
      () => unwrapDek(kek, issued.wrappedDek),
      "unwrapping the certificate key",
    );
    const openItem = (item: DeliverableSecret) =>
      onHost(
        async () =>
          new TextDecoder().decode(
            await open(dek, item.sealed, versionAad(item.binding, item.version)),
          ),
        `opening ${item.name}`,
      );
    return {
      certificatePem: yield* openItem(certItem),
      keyPem: yield* openItem(keyItem),
    };
  });

// HTTP-01 (custom domains, ADR-025): the presenter publishes the planned entries through the caller's port. The
// caller's port must not return before every planned edge serves the response, because the ACME server checks once
// per challenge and a failed check cannot be retried on the same challenge.
// publish returns the ids of the edges that confirmed they serve the entries. The presenter returns only when every
// planned edge is among them; a missing confirmation is a Conflict, since the ACME server would check a host that
// answers 404 on some edges and fail the order with no retry on the same challenge.
export const http01Presenter = <E>(input: {
  readonly status: DomainStatusName;
  readonly edges: ReadonlyArray<Edge>;
  readonly accountThumbprint: string;
  readonly publish: (
    entries: ReadonlyArray<ChallengeEntry>,
  ) => Effect.Effect<ReadonlyArray<string>, E>;
  readonly withdraw: (entries: ReadonlyArray<ChallengeEntry>) => Effect.Effect<void, E>;
}): Presenter<E | ValidationError | Conflict> => {
  const plan = (presented: Presented) =>
    Effect.try({
      // planHttp01Challenge throws only ValidationError and Conflict, the two tagged errors this presenter declares.
      try: () =>
        planHttp01Challenge({
          host: presented.identifier,
          token: presented.challenge.token,
          accountThumbprint: input.accountThumbprint,
          status: input.status,
          edges: input.edges,
        }),
      catch: (error) => error as ValidationError | Conflict,
    });
  return {
    challengeType: "http-01",
    present: (presented) =>
      Effect.gen(function* () {
        const entries = yield* plan(presented);
        const served = new Set(yield* input.publish(entries));
        const missing = entries.filter((entry) => !served.has(entry.edgeId));
        if (missing.length > 0)
          return yield* Effect.fail(
            new Conflict({
              cause: `${missing.length} edge(s) did not confirm the HTTP-01 response for ${presented.identifier}: ${missing.map((entry) => entry.edgeId).join(", ")}`,
              fix: "Check that every edge is healthy and serves the challenge path, then issue the certificate again",
            }),
          );
      }),
    withdraw: (presented) => Effect.flatMap(plan(presented), input.withdraw),
  };
};
