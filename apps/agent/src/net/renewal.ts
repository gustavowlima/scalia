// Certificate renewal decision (T028, FR-060, RNF-03). The agent identity lives 24 h. Renewal starts once half
// of the lifetime has passed, so a failed attempt still leaves time to retry. The clock is an input: this module
// reads no time on its own. The window comes from the certificate fields the caller parsed.

import { Effect } from "effect";
import type { Refusal, Result } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

export const MAX_CERT_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type RenewalDecision = "wait" | "renew" | "expired";

export type RenewalRefusal = Refusal<"invalid-window" | "invalid-clock" | "lifetime-too-long">;

export const renewalDecision = (input: {
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly now: Date;
}): Result<RenewalDecision, RenewalRefusal> => {
  const start = input.notBefore.getTime();
  const end = input.notAfter.getTime();
  const now = input.now.getTime();
  const lifetime = end - start;
  if (!(lifetime > 0))
    return fail(
      "invalid-window",
      "notAfter is not later than notBefore",
      "read the validity window from the certificate fields",
    );
  if (lifetime > MAX_CERT_LIFETIME_MS)
    return fail(
      "lifetime-too-long",
      `the certificate lifetime is ${lifetime / 3_600_000} h, above the 24 h limit`,
      "ask the panel to issue a certificate with a 24 h lifetime; the agent refuses longer ones",
    );
  if (Number.isNaN(now))
    return fail(
      "invalid-clock",
      "the clock value is not a valid date",
      "pass the current time as a Date",
    );
  if (now >= end) return { ok: true, value: "expired" };
  if (now >= start + lifetime / 2) return { ok: true, value: "renew" };
  return { ok: true, value: "wait" };
};

export type CertificateWindow = { readonly notBefore: Date; readonly notAfter: Date };

export type RenewalOutcome =
  | { readonly kind: "kept"; readonly window: CertificateWindow }
  | {
      readonly kind: "renewed";
      readonly window: CertificateWindow;
      readonly certificatePem: string;
    };

// Checks the window at `now` and asks the panel for a new certificate only when the decision says renew. The request
// is an effect the caller supplies (the agent.renew call), so this module stays free of sockets. A reply whose window
// the decision refuses, or that is already expired, is a refusal: the agent keeps no certificate it cannot use.
export const renewWhenDue = <E>(
  current: CertificateWindow,
  now: Date,
  request: Effect.Effect<
    { readonly certificatePem: string; readonly notBefore: string; readonly notAfter: string },
    E
  >,
): Effect.Effect<Result<RenewalOutcome, RenewalRefusal>, E> =>
  Effect.gen(function* () {
    const decision = renewalDecision({ ...current, now });
    if (!decision.ok) return decision;
    // Renew once half the lifetime has passed, and also when the certificate has expired: the panel decides then.
    if (decision.value === "wait") return { ok: true, value: { kind: "kept", window: current } };
    const reply = yield* request;
    const window = { notBefore: new Date(reply.notBefore), notAfter: new Date(reply.notAfter) };
    const check = renewalDecision({ ...window, now });
    if (!check.ok) return check;
    if (check.value === "expired")
      return fail(
        "invalid-window",
        "the renewed certificate is already expired",
        "ask the panel to check its clock and issue a certificate that is valid now",
      );
    return {
      ok: true,
      value: { kind: "renewed", window, certificatePem: reply.certificatePem },
    };
  });
