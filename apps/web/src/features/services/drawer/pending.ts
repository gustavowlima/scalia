// A tab shows the orange dot when something in it waits for the person (DESIGN.md). Networking waits while a custom
// domain has no TXT record yet (S10 states: pending_verification).
export const networkingPending = (domains: ReadonlyArray<{ readonly status: string }>): boolean =>
  domains.some((d) => d.status === "pending_verification");
