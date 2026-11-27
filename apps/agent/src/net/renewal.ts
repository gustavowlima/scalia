// Certificate renewal decision (T028, FR-060, RNF-03). The agent identity lives 24 h. Renewal starts once half
// of the lifetime has passed, so a failed attempt still leaves time to retry. The clock is an input: this module
// reads no time on its own. The window comes from the certificate fields the caller parsed.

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
