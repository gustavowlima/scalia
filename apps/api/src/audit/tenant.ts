import type { DrainContext } from "evlog";

// The organization an audit record belongs to. It rides on the record's target as tenantId (evlog keeps extra target
// fields as they are). A record with no organization returns "", which no organization-scoped query matches.
export const tenantOf = (ctx: DrainContext): string => {
  const tenant = ctx.event.audit?.target?.tenantId;
  return typeof tenant === "string" ? tenant : "";
};
