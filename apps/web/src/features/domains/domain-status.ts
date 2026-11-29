import type { StatusTone } from "@/components";

// The states a domain moves through (packages/domain DomainStatus). The panel sends the name; the screen says the
// state in plain words, and colours only the states that need a person (DESIGN.md quiet colour rule).
const LABELS = new Map<string, { readonly label: string; readonly tone: StatusTone }>([
  ["pending_verification", { label: "Waiting for TXT", tone: "warning" }],
  ["verified", { label: "Verified, issuing certificate", tone: "muted" }],
  ["issuing", { label: "Issuing certificate", tone: "muted" }],
  ["active", { label: "Active", tone: "success" }],
  ["renewing", { label: "Renewing certificate", tone: "muted" }],
  ["renewal_failed", { label: "Renewal failed", tone: "danger" }],
]);

export const domainStatus = (
  status: string,
): { readonly label: string; readonly tone: StatusTone } =>
  LABELS.get(status) ?? { label: status, tone: "muted" };

// FR-024: a certificate within 21 days of expiry whose renewal failed raises an alert. A renewal that has not failed, or a
// certificate with more time left, raises none. Returns the plain-words line, or undefined when there is nothing to show.
export const RENEWAL_ALERT_DAYS = 21;
export const renewalAlert = (
  domain: {
    readonly host: string;
    readonly status: string;
    readonly certExpiresAt?: string | null | undefined;
  },
  now: Date,
): string | undefined => {
  if (domain.status !== "renewal_failed" || !domain.certExpiresAt) return undefined;
  const days = (Date.parse(domain.certExpiresAt) - now.getTime()) / 86_400_000;
  if (!(days <= RENEWAL_ALERT_DAYS)) return undefined;
  const when = days <= 0 ? "has expired" : `expires in ${Math.floor(days)} days`;
  return `The certificate for ${domain.host} ${when} and renewal failed. Fix: check the domain's DNS and TXT records, then verify it again.`;
};
