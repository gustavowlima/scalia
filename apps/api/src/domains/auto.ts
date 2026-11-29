import { Conflict, ValidationError } from "@scalia/contracts";
import type { DeliveryBundle } from "@scalia/delivery";
import { deliverToVm } from "@scalia/delivery";
import { Context, Effect, Schedule, Schema } from "effect";
import type { KeyBytes } from "@/crypto/envelope";
import type { IssuedCertificate, Presenter } from "@/domains/acme";
import { dns01Value, issueCertificate } from "@/domains/acme";
import type { DnsUnavailable, TxtResolverShape } from "@/domains/custom";
import { TxtResolver, validateCustomHost } from "@/domains/custom";

// Automatic subdomain certificate (T043, ADR-025): one wildcard certificate for the platform base domain, issued by
// the panel through DNS-01 and delivered to every edge sealed for that edge's key. The DNS credential lives only in
// the DnsProvider adapter on the panel; edges never see it.

export class DnsProviderFailed extends Schema.TaggedError<DnsProviderFailed>()(
  "DnsProviderFailed",
  {
    cause: Schema.String,
    fix: Schema.String,
  },
) {}

export class PropagationPending extends Schema.TaggedError<PropagationPending>()(
  "PropagationPending",
  { cause: Schema.String, fix: Schema.String },
) {}

// The DNS provider port. The real adapter is Cloudflare (domains/cloudflare-dns.ts, decision 2026-11-29); tests use a fake.
// setTxt must return once the record is accepted by the provider; visibility is checked by the flow through TxtResolver.
export type DnsProviderShape = {
  readonly setTxt: (name: string, value: string) => Effect.Effect<void, DnsProviderFailed>;
  readonly removeTxt: (name: string, value: string) => Effect.Effect<void, DnsProviderFailed>;
};

export class DnsProvider extends Context.Service<DnsProvider, DnsProviderShape>()(
  "api/domains/DnsProvider",
) {}

// Poll schedule for TXT visibility. Timing is a value: production passes DEFAULT_PROPAGATION, tests pass a schedule
// with no delay.
export const DEFAULT_PROPAGATION: Schedule.Schedule<unknown> = Schedule.spaced("5 seconds").pipe(
  Schedule.upTo({ times: 24 }),
);

// The wildcard name for a platform base domain: *.apps.example.com for apps.example.com.
export const wildcardFor = (base: string): Effect.Effect<string, ValidationError> => {
  const checked = validateCustomHost(base);
  return checked.ok
    ? Effect.succeed(`*.${checked.value}`)
    : Effect.fail(new ValidationError({ field: "base", cause: checked.cause, fix: checked.fix }));
};

const awaitTxt = (
  resolver: TxtResolverShape,
  name: string,
  value: string,
  propagation: Schedule.Schedule<unknown>,
): Effect.Effect<void, DnsUnavailable | PropagationPending> =>
  Effect.gen(function* () {
    const values = yield* resolver.txt(name);
    if (!values.includes(value))
      return yield* Effect.fail(
        new PropagationPending({
          cause: `the TXT record at ${name} is not visible yet`,
          fix: "Wait for the DNS provider to publish the record; the flow retries on its own",
        }),
      );
  }).pipe(Effect.retry(propagation));

// DNS-01 presenter. The authorization identifier is the base domain (the wildcard covers it), so the record is
// _acme-challenge.<base> (RFC 8555 section 8.4). Withdraw runs after the order, success or failure.
export const dnsPresenter = (input: {
  readonly provider: DnsProviderShape;
  readonly resolver: TxtResolverShape;
  readonly propagation: Schedule.Schedule<unknown>;
}): Presenter<DnsProviderFailed | DnsUnavailable | PropagationPending> => {
  const recordFor = (identifier: string, keyAuthorization: string) => ({
    name: `_acme-challenge.${identifier}`,
    value: dns01Value(keyAuthorization),
  });
  return {
    challengeType: "dns-01",
    present: (presented) => {
      const record = recordFor(presented.identifier, presented.keyAuthorization);
      return input.provider
        .setTxt(record.name, record.value)
        .pipe(
          Effect.andThen(awaitTxt(input.resolver, record.name, record.value, input.propagation)),
        );
    },
    withdraw: (presented) => {
      const record = recordFor(presented.identifier, presented.keyAuthorization);
      return input.provider.removeTxt(record.name, record.value);
    },
  };
};

export const issueWildcard = (input: {
  readonly base: string;
  readonly kek: KeyBytes;
  readonly version: number;
  readonly propagation?: Schedule.Schedule<unknown>;
}) =>
  Effect.gen(function* () {
    const wildcard = yield* wildcardFor(input.base);
    const provider = yield* DnsProvider;
    const resolver = yield* TxtResolver;
    return yield* issueCertificate({
      identifiers: [wildcard],
      presenter: dnsPresenter({
        provider,
        resolver,
        propagation: input.propagation ?? DEFAULT_PROPAGATION,
      }),
      kek: input.kek,
      binding: `tls:${wildcard}`,
      version: input.version,
    });
  });

// Delivery to edges: the certificate items are sealed under the certificate's DEK, which the caller unwraps under the KEK
// first (acme.ts openIssuedCertificate reads the same envelope). deliverToVm opens the items with that DEK and reseals
// each bundle for one edge's P-256 key. A bundle for one edge cannot be opened by another.
export type EdgeKey = { readonly edgeId: string; readonly publicKey: string };

export const deliverToEdges = (
  issued: IssuedCertificate,
  edges: ReadonlyArray<EdgeKey>,
  dek: KeyBytes,
): Effect.Effect<
  ReadonlyArray<{ readonly edgeId: string; readonly bundle: DeliveryBundle }>,
  ValidationError
> =>
  Effect.forEach(
    edges,
    (edge) =>
      Effect.tryPromise({
        // deliverToVm throws only ValidationError: a malformed edge key or an item that fails authentication.
        try: () => deliverToVm(edge.publicKey, issued.items, dek),
        catch: (error) => error as ValidationError,
      }).pipe(Effect.map((bundle) => ({ edgeId: edge.edgeId, bundle }))),
    { concurrency: "unbounded" },
  );

// The certificate an edge installs: its host (the primary name, the wildcard name for a wildcard) and the version its items
// are sealed at. The edge names its files and the agent checks the version from it.
export type InstalledCertificate = { readonly host: string; readonly version: number };

// Installs a certificate on every planned edge: each bundle is sealed to that edge's key, then the install port carries it.
// The rule is all-or-nothing: the certificate counts as delivered only when every edge confirmed, so the caller stores it
// only then. A failed edge is named with its cause; the others are still attempted, so one bad edge does not hide another.
export const installOnEdges = (input: {
  readonly issued: IssuedCertificate;
  readonly certificate: InstalledCertificate;
  readonly edges: ReadonlyArray<{ readonly id: string; readonly deliveryPublicKey: string | null }>;
  readonly dek: KeyBytes;
  readonly install: (
    edgeId: string,
    bundle: DeliveryBundle,
    certificate: InstalledCertificate,
  ) => Effect.Effect<void, Conflict>;
}): Effect.Effect<void, Conflict> =>
  Effect.gen(function* () {
    const attempts = yield* Effect.forEach(
      input.edges,
      (edge) =>
        Effect.gen(function* () {
          if (edge.deliveryPublicKey === null)
            return yield* new Conflict({
              cause: `edge ${edge.id} has no delivery key recorded`,
              fix: "Register the edge again so its delivery key is recorded, then renew",
            });
          const sealed = yield* deliverToEdges(
            input.issued,
            [{ edgeId: edge.id, publicKey: edge.deliveryPublicKey }],
            input.dek,
          ).pipe(
            Effect.mapError(
              (error) =>
                new Conflict({
                  cause: `the certificate cannot be sealed for edge ${edge.id}: ${error.cause}`,
                  fix: error.fix,
                }),
            ),
          );
          for (const bundle of sealed)
            yield* input.install(bundle.edgeId, bundle.bundle, input.certificate);
        }).pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const failed = attempts.flatMap((attempt) =>
      attempt._tag === "Failure" ? [attempt.failure] : [],
    );
    if (failed.length > 0)
      return yield* new Conflict({
        cause: `${failed.length} edge(s) did not receive the certificate: ${failed.map((error) => error.cause).join("; ")}`,
        fix: failed[0]?.fix ?? "Fix the edge named above, then renew again",
      });
  });
