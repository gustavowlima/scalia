// Certificate renewal for custom domains (T084). renewalAction is pure; the scheduled routine acts on it through the
// CertificateRenewal service, which the caller provides (the ACME issuer and the store).
import { Context, Data, Effect, Schedule } from "effect";
import type { Job } from "@/jobs/runner";

export type RenewalAction = "ok" | "renew" | "alert";

const DAY_MS = 86_400_000;
const RENEW_WITHIN_DAYS = 30;
const ALERT_WITHIN_DAYS = 21;

// "alert" also means renewal is still attempted; it takes over from "renew" at 21 days or less.
export const renewalAction = (certExpiresAt: Date | null, now: Date): RenewalAction => {
  // No certificate yet: the first issuance is the "renew" action (a failure is retried the next day, never an alert).
  if (certExpiresAt === null) return "renew";
  const daysLeft = (certExpiresAt.getTime() - now.getTime()) / DAY_MS;
  if (daysLeft <= ALERT_WITHIN_DAYS) return "alert";
  if (daysLeft <= RENEW_WITHIN_DAYS) return "renew";
  return "ok";
};

export class RenewalFailed extends Data.TaggedError("RenewalFailed")<{
  readonly cause: string;
  readonly fix: string;
}> {}

export type CertificateRecord = {
  readonly id: string;
  readonly hostname: string;
  // Null for a verified domain whose first certificate has not been issued yet.
  readonly expiresAt: Date | null;
};

export type CertificateRenewalShape = {
  readonly certificates: Effect.Effect<ReadonlyArray<CertificateRecord>>;
  readonly now: Effect.Effect<Date>;
  readonly renew: (certificateId: string) => Effect.Effect<void, RenewalFailed>;
  readonly alert: (certificateId: string, cause: string, fix: string) => Effect.Effect<void>;
};

export class CertificateRenewal extends Context.Service<
  CertificateRenewal,
  CertificateRenewalShape
>()("api/domains/CertificateRenewal") {}

// Checked daily: renewal starts 30 days before expiry, so a missed day still leaves weeks of retries.
export const DEFAULT_RENEWAL_SCHEDULE = Schedule.spaced("1 day");

// A failed renewal logs its cause and fix every time. From 30 to 22 days from expiry the line is a warning (the next run
// retries it); from 21 days on it is an alert, when the owner has to act. The level depends on the window, the text does not.
export const renewalJob = (
  schedule: Schedule.Schedule<unknown, unknown> = DEFAULT_RENEWAL_SCHEDULE,
): Job<CertificateRenewal> => ({
  name: "certificate-renewal",
  schedule,
  run: Effect.gen(function* () {
    const port = yield* CertificateRenewal;
    const now = yield* port.now;
    const certificates = yield* port.certificates;
    yield* Effect.all(
      certificates.flatMap((certificate) => {
        const action = renewalAction(certificate.expiresAt, now);
        if (action === "ok") return [];
        return [
          port
            .renew(certificate.id)
            .pipe(
              Effect.catch((failure) =>
                action === "alert"
                  ? port.alert(certificate.id, failure.cause, failure.fix)
                  : Effect.logWarning(
                      `renewal of ${certificate.hostname} failed: ${failure.cause}. Fix: ${failure.fix}. Retrying on the next run`,
                    ),
              ),
            ),
        ];
      }),
      { concurrency: "unbounded", discard: true },
    );
  }),
});
