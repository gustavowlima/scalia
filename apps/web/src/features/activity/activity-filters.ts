// Rules of the Activity screen (FR-032). The filters are sent to audit.page (person, resource, outcome, action, from),
// so the panel does the filtering; the screen only maps its choices and groups what comes back.

export const ANY = "any";
export type Period = "7d" | "30d" | "all";

export type ActivityFilters = {
  readonly person: string;
  readonly resource: string;
  readonly result: string;
  readonly action: string;
  readonly period: Period;
};

export type ActivityEvent = {
  readonly id: string;
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly outcome: string;
  readonly at: string;
};

// The audit.page request fields the filters become. A filter left at "any" or a period of "all" is not sent at all.
export type AuditPageFilters = {
  readonly person?: string;
  readonly resource?: string;
  readonly outcome?: string;
  readonly action?: string;
  readonly from?: string;
};

const DAY = 24 * 60 * 60 * 1000;
const PERIOD_DAYS: Record<Exclude<Period, "all">, number> = { "7d": 7, "30d": 30 };

export const auditPageFilters = (filters: ActivityFilters, now: number): AuditPageFilters => ({
  ...(filters.person === ANY ? {} : { person: filters.person }),
  ...(filters.resource === ANY ? {} : { resource: filters.resource }),
  ...(filters.result === ANY ? {} : { outcome: filters.result }),
  ...(filters.action === ANY ? {} : { action: filters.action }),
  ...(filters.period === "all"
    ? {}
    : { from: new Date(now - PERIOD_DAYS[filters.period] * DAY).toISOString() }),
});

// Whether an empty result is the filters' doing: a filter (the default period included) was sent and the unfiltered
// trail has events. An organization with no event at all has an empty trail, not a filtered one.
export const hiddenByFilters = (request: AuditPageFilters, trailSize: number) =>
  Object.keys(request).length > 0 && trailSize > 0;

// The distinct values of one field, sorted, for a filter's options. Taken from the unfiltered trail.
export const optionsOf = (
  events: ReadonlyArray<ActivityEvent>,
  field: "actor" | "target" | "outcome" | "action",
) => [...new Set(events.map((e) => e[field]).filter((v) => v !== ""))].sort();

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const labelOf = (ms: number, now: number) => {
  if (dayKey(ms) === dayKey(now)) return "Today";
  if (dayKey(ms) === dayKey(now - DAY)) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
};

// Newest first, in groups by local day (Today, Yesterday, then the date).
export const groupByDay = (
  events: ReadonlyArray<ActivityEvent>,
  now: number,
): ReadonlyArray<{ readonly label: string; readonly events: ReadonlyArray<ActivityEvent> }> => {
  const sorted = [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const groups: Array<{ label: string; events: ActivityEvent[] }> = [];
  for (const e of sorted) {
    const ms = Date.parse(e.at);
    const label = labelOf(ms, now);
    const last = groups.at(-1);
    if (last && last.label === label) last.events.push(e);
    else groups.push({ label, events: [e] });
  }
  return groups;
};

export type TrailStats = {
  readonly events: number;
  readonly deploys: number;
  readonly denied: number;
  readonly reveals: number;
};

// The four tiles of the period (frame 2I_6s9xt-y): every event at or after `from`, the deploys and rollbacks that ran,
// the refused actions, and the secret values shown. Counted from the whole unfiltered trail, so the other filters do
// not change them; a denied deploy or reveal counts only as denied.
export const trailStats = (
  events: ReadonlyArray<ActivityEvent>,
  from: string | undefined,
): TrailStats => {
  const start = from === undefined ? Number.NEGATIVE_INFINITY : Date.parse(from);
  const inPeriod = events.filter((e) => Date.parse(e.at) >= start);
  const allowed = inPeriod.filter((e) => e.outcome !== "denied");
  return {
    events: inPeriod.length,
    deploys: allowed.filter((e) => e.action.startsWith("deploy.")).length,
    denied: inPeriod.length - allowed.length,
    reveals: allowed.filter((e) => e.action === "secret.reveal").length,
  };
};
