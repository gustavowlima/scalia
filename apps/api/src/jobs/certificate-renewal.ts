// The CertificateRenewal adapter (T084): the certificates come from the custom domains that hold one, the renewal is
// the ACME order of domains/acme.ts (HTTP-01 through the edges), and an alert is a log line. The renewal Effect needs
// the ACME gateway and the edge ports; the caller provides them, so this module names no account key or key material.

import type { Conflict } from "@scalia/contracts";
import type { DeliveryBundle } from "@scalia/delivery";
import { Clock, Effect, Layer } from "effect";
import type { KeyBytes } from "@/crypto/envelope";
import { unwrapDek } from "@/crypto/envelope";
import {
  type AcmeGateway,
  type ChallengeEntry,
  http01Presenter,
  type IssuedCertificate,
  issueCertificate,
  onHost,
} from "@/domains/acme";
import { type InstalledCertificate, installOnEdges } from "@/domains/auto";
import type { EdgeTarget } from "@/domains/edge-routes";
import {
  type CertificateRecord,
  CertificateRenewal,
  type CertificateRenewalShape,
  RenewalFailed,
} from "@/domains/renew";

export type AcmeRenewalOptions = {
  // The status the challenge is planned for. The renewal path (domains/acme-account-renewal.ts) moves the domain to "renewing"
  // (a renewal) or "issuing" (a first issuance) before it calls this, and plans with the status the row has after that write.
  readonly status: "issuing" | "renewing";
  readonly accountThumbprint: string;
  readonly kek: KeyBytes;
  readonly edges: Effect.Effect<ReadonlyArray<EdgeTarget>, RenewalFailed>;
  // The ports have no requirements of their own: the caller provides the edge store and the agent hub before passing them.
  readonly publish: (
    entries: ReadonlyArray<ChallengeEntry>,
  ) => Effect.Effect<ReadonlyArray<string>, Conflict>;
  readonly withdraw: (entries: ReadonlyArray<ChallengeEntry>) => Effect.Effect<void, Conflict>;
  // Carries the sealed certificate to one edge, with the host and version it is for. A renewal stores its certificate only
  // when every planned edge installed it.
  readonly install: (
    edgeId: string,
    bundle: DeliveryBundle,
    certificate: InstalledCertificate,
  ) => Effect.Effect<void, Conflict>;
};

// One renewal: a new order for the host, the proof presented to every planned edge, the certificate installed on every
// planned edge, and the certificate sealed under its own DEK (wrapped under the KEK). The caller stores the result; this
// function writes nothing. The version is the clock in milliseconds: it grows with every issuance, which the sealing needs.
export const acmeRenewal =
  (options: AcmeRenewalOptions) =>
  (certificate: CertificateRecord): Effect.Effect<IssuedCertificate, RenewalFailed, AcmeGateway> =>
    Effect.gen(function* () {
      const version = yield* Clock.currentTimeMillis;
      const edges = yield* options.edges;
      const issued = yield* issueCertificate({
        identifiers: [certificate.hostname],
        presenter: http01Presenter({
          status: options.status,
          edges,
          accountThumbprint: options.accountThumbprint,
          publish: options.publish,
          withdraw: options.withdraw,
        }),
        kek: options.kek,
        binding: `tls:${certificate.hostname}`,
        version,
      });
      // The DEK is unwrapped here only to seal the bundles for the edges; it is not kept.
      const dek = yield* onHost(
        () => unwrapDek(options.kek, issued.wrappedDek),
        "unwrapping the certificate key",
      );
      yield* installOnEdges({
        issued,
        certificate: { host: certificate.hostname, version },
        edges,
        dek,
        install: options.install,
      });
      return issued;
    }).pipe(Effect.mapError((error) => new RenewalFailed({ cause: error.cause, fix: error.fix })));

// The job's service. `renewOne` is the renewal of one certificate; a failure is a RenewalFailed the job decides on.
export const certificateRenewalLayer = (input: {
  readonly certificates: Effect.Effect<ReadonlyArray<CertificateRecord>>;
  readonly renewOne: (certificate: CertificateRecord) => Effect.Effect<void, RenewalFailed>;
}) =>
  Layer.succeed(CertificateRenewal, {
    certificates: input.certificates,
    now: Clock.currentTimeMillis.pipe(Effect.map((millis) => new Date(millis))),
    renew: (certificateId) =>
      input.certificates.pipe(
        Effect.flatMap((certificates) => {
          const certificate = certificates.find((candidate) => candidate.id === certificateId);
          return certificate === undefined
            ? Effect.fail(
                new RenewalFailed({
                  cause: `no certificate with id ${certificateId}`,
                  fix: "Check the domain rows that hold a certificate",
                }),
              )
            : input.renewOne(certificate);
        }),
      ),
    alert: (certificateId, cause, fix) =>
      Effect.logError(`certificate ${certificateId} cannot be renewed: ${cause}. Fix: ${fix}`),
  } satisfies CertificateRenewalShape);
