import { ValidationError } from "@scalia/contracts";
import type { Tenant } from "@/observability/tenant";

// Fixed windows and line cap (T079). A query without both bounds cannot be built, so no read is unbounded.
const DAY_MS = 86_400_000;
export const LOG_WINDOW_MAX_MS = 7 * DAY_MS;
export const METRICS_WINDOW_MAX_MS = 30 * DAY_MS;
export const QUERY_LIMIT_MAX = 5000;

export type TimeWindow = { readonly from: string; readonly to: string };

// Structured on purpose: an injected store adapter turns this object into its own request.
// The tenant comes only from tenantFor, never from the request body.
export type ObservabilityQuery = {
  readonly kind: "logs" | "metrics";
  readonly tenantId: string;
  readonly serviceId: string;
  readonly release?: string;
  readonly replica?: string;
  readonly window: TimeWindow;
  readonly limit: number;
};

export type ObservabilityQueryInput = {
  readonly tenant: Tenant;
  readonly serviceId: string;
  readonly release?: string;
  readonly replica?: string;
  readonly from: Date;
  readonly to: Date;
  readonly limit: number;
};

const refuse = (field: string, cause: string, fix: string): never => {
  throw new ValidationError({ field, cause, fix });
};

const boundOf = (value: Date | undefined, field: string): number => {
  if (value === undefined)
    return refuse(
      field,
      "the window has no bound; an unbounded query is refused",
      "Send both from and to as dates",
    );
  const ms = value.getTime();
  if (Number.isNaN(ms))
    return refuse(field, "the window bound is not a valid date", "Send a valid date");
  return ms;
};

const build = (
  kind: ObservabilityQuery["kind"],
  maxWindowMs: number,
  input: ObservabilityQueryInput,
): ObservabilityQuery => {
  if (input.tenant.orgId === "")
    refuse(
      "tenant",
      "the tenant is empty",
      "Derive the tenant with tenantFor before building a query",
    );
  if (input.serviceId === "")
    refuse("serviceId", "the service id is empty", "Send the id of the service to read");
  const from = boundOf(input.from, "from");
  const to = boundOf(input.to, "to");
  if (to <= from)
    refuse("to", "the window ends before it starts", "Send a to date later than from");
  const windowMs = to - from;
  const maxDays = maxWindowMs / DAY_MS;
  if (windowMs > maxWindowMs)
    refuse(
      "to",
      `the window is ${windowMs / DAY_MS} days, the limit for ${kind} is ${maxDays}`,
      `Narrow the window to ${maxDays} days or less and page through the rest`,
    );
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > QUERY_LIMIT_MAX)
    refuse(
      "limit",
      `limit ${input.limit} is outside 1 to ${QUERY_LIMIT_MAX}`,
      `Send a limit from 1 to ${QUERY_LIMIT_MAX}`,
    );
  return {
    kind,
    tenantId: input.tenant.orgId,
    serviceId: input.serviceId,
    ...(input.release === undefined ? {} : { release: input.release }),
    ...(input.replica === undefined ? {} : { replica: input.replica }),
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    limit: input.limit,
  };
};

export const buildLogQuery = (input: ObservabilityQueryInput): ObservabilityQuery =>
  build("logs", LOG_WINDOW_MAX_MS, input);

export const buildMetricsQuery = (input: ObservabilityQueryInput): ObservabilityQuery =>
  build("metrics", METRICS_WINDOW_MAX_MS, input);
