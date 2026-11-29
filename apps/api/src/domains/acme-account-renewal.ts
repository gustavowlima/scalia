// One custom-domain renewal (T084), signed with the panel's ACME account (acme-account.ts). The renewal walks the status
// of the domain row, and every step is one write through the DomainStore port (domains/custom.ts):
//   active | renewal_failed -> renewing   before the account is opened and the ACME order starts
//   renewing -> active                    with the new expiry and the sealed certificate, in one write
//   renewing -> renewal_failed            when any step after the first write fails
// A row whose status cannot move to renewing is refused before anything is written. The HTTP-01 flow is acmeRenewal in
// jobs/certificate-renewal.ts; this module chooses the key and the gateway, and owns the status writes.
import { canTransition, DomainStatus } from "@scalia/domain";
import { Effect } from "effect";
import type { KeyBytes } from "@/crypto/envelope";
import { type AcmeFailure, AcmeGateway, type AcmeGatewayShape } from "@/domains/acme";
import { type AcmeAccountStore, ensureAccountKey } from "@/domains/acme-account";
import { DomainStore, type DomainStoreShape } from "@/domains/custom";
import { type CertificateRecord, RenewalFailed } from "@/domains/renew";
import { type AcmeRenewalOptions, acmeRenewal } from "@/jobs/certificate-renewal";

export type AccountRenewalInput = {
  readonly directoryUrl: string;
  readonly kek: KeyBytes;
  // The gateway for an account key: the production one is acmeHttpGateway, the tests pass a fake.
  readonly gateway: (accountKeyPem: string) => Effect.Effect<AcmeGatewayShape, AcmeFailure>;
  readonly edges: AcmeRenewalOptions["edges"];
  readonly publish: AcmeRenewalOptions["publish"];
  readonly withdraw: AcmeRenewalOptions["withdraw"];
  readonly install: AcmeRenewalOptions["install"];
};

const toRenewalFailed = (error: AcmeFailure) =>
  new RenewalFailed({ cause: error.cause, fix: error.fix });

// The account, the gateway and the ACME renewal. The planner gets the status the row has after the move to renewing,
// read back here, so the plan follows the store and not a literal.
const order = (
  input: AccountRenewalInput,
  store: DomainStoreShape,
  certificate: CertificateRecord,
) =>
  Effect.gen(function* () {
    const account = yield* ensureAccountKey({
      directoryUrl: input.directoryUrl,
      kek: input.kek,
    }).pipe(Effect.mapError(toRenewalFailed));
    const gateway = yield* input.gateway(account.pem).pipe(Effect.mapError(toRenewalFailed));
    const row = yield* store.findByHost(certificate.hostname);
    // The order runs in renewing (a renewal) or issuing (a first issuance); the caller moved the row there.
    if (row === null || (row.status !== "renewing" && row.status !== "issuing"))
      return yield* Effect.fail(
        new RenewalFailed({
          cause: `domain "${certificate.hostname}" left renewing before its order started (status ${row?.status ?? "missing"})`,
          fix: "Check the domain with domain.get, then run the renewal again",
        }),
      );
    return yield* acmeRenewal({
      status: row.status,
      accountThumbprint: account.thumbprint,
      kek: input.kek,
      edges: input.edges,
      publish: input.publish,
      withdraw: input.withdraw,
      install: input.install,
    })(certificate).pipe(Effect.provideService(AcmeGateway, AcmeGateway.of(gateway)));
  });

// A renewal that stops after the move to renewing and before its last write leaves the row in renewing; the next run
// renews it again (canTransition allows renewing to renewing), so no domain is stuck.
export const renewWithAccount =
  (input: AccountRenewalInput) =>
  (
    certificate: CertificateRecord,
  ): Effect.Effect<void, RenewalFailed, AcmeAccountStore | DomainStore> =>
    Effect.gen(function* () {
      const store = yield* DomainStore;
      const host = certificate.hostname;
      const row = yield* store.findByHost(host);
      if (row === null)
        return yield* Effect.fail(
          new RenewalFailed({
            cause: `no custom domain "${host}"`,
            fix: "Add the domain with domain.add; a certificate is renewed only for a domain row that still exists",
          }),
        );
      // A verified domain without a certificate is issued for the first time (verified -> issuing); a domain with one is renewed
      // (active or renewal_failed -> renewing). A failure leaves the row where the next run can start again.
      const first = row.status === "verified";
      const next = first ? "issuing" : "renewing";
      if (!canTransition(DomainStatus, row.status, next))
        return yield* Effect.fail(
          new RenewalFailed({
            cause: `domain "${host}" has status "${row.status}", a first issuance starts from "verified" and a renewal from "active" or "renewal_failed"`,
            fix: "Check the domain with domain.get; a domain that is pending verification or being issued is not renewed",
          }),
        );
      yield* store.setStatus(host, next);
      const issued = yield* order(input, store, certificate).pipe(
        Effect.tapError(() => store.setStatus(host, first ? "verified" : "renewal_failed")),
      );
      yield* store.saveCertificate(host, issued);
    });
