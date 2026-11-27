// Certificate renewal decision for custom domains (T084). Pure: the scheduler runs it and acts on the result.

export type RenewalAction = "ok" | "renew" | "alert";

const DAY_MS = 86_400_000;
const RENEW_WITHIN_DAYS = 30;
const ALERT_WITHIN_DAYS = 21;

// "alert" also means renewal is still attempted; it takes over from "renew" at 21 days or less.
export const renewalAction = (certExpiresAt: Date, now: Date): RenewalAction => {
  const daysLeft = (certExpiresAt.getTime() - now.getTime()) / DAY_MS;
  if (daysLeft <= ALERT_WITHIN_DAYS) return "alert";
  if (daysLeft <= RENEW_WITHIN_DAYS) return "renew";
  return "ok";
};
