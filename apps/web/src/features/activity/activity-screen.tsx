import { IconListSearch } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import {
  AppShell,
  Button,
  EmptyState,
  ErrorNotice,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatTile,
} from "@/components";
import {
  type ActivityFilters,
  ANY,
  auditPageFilters,
  groupByDay,
  hiddenByFilters,
  optionsOf,
  type Period,
  type TrailStats,
  trailStats,
} from "@/features/activity/activity-filters";
import { ActivityList } from "@/features/activity/activity-list";
import { ExportTrail } from "@/features/activity/export-trail";
import { useTrail } from "@/features/activity/use-trail";
import { choiceOf } from "@/lib/choice";
import { call, type Panel } from "@/rpc/client";

const PERIODS: ReadonlyArray<Period> = ["7d", "30d", "all"];
const PERIOD_LABEL: Record<Period, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
};

// Activity (2I_6s9xt-y), phase 1 (C-02, C-15). The filters go to audit.page (FR-032): person, resource, result, action
// and a period (from). Denials stay in the list, marked.
export function ActivityScreen({ orgId }: { orgId: string }) {
  const [filters, setFilters] = useState<ActivityFilters>({
    person: ANY,
    resource: ANY,
    result: ANY,
    action: ANY,
    period: "7d",
  });
  // Fixed while the screen is open, so the periods do not drift under the list.
  const now = useMemo(() => Date.now(), []);
  const request = useMemo(() => auditPageFilters(filters, now), [filters, now]);

  // The filtered trail is what the list shows. The options come from the unfiltered trail, so choosing one filter does
  // not hide the values of the others. With no filter set, both are the same query.
  const shown = useTrail(orgId, request);
  const all = useTrail(orgId, {});
  const groups = useMemo(() => groupByDay(shown.events, now), [shown.events, now]);
  const set = (patch: Partial<ActivityFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const filtered = hiddenByFilters(request, all.events.length);
  // The unfiltered trail is read to its end before the counts are shown, so a tile never shows a partial number.
  const stats = useMemo(
    () => (all.isSuccess && !all.loadingMore ? trailStats(all.events, request.from) : undefined),
    [all.isSuccess, all.loadingMore, all.events, request.from],
  );

  return (
    <AppShell
      current="activity"
      title="Activity"
      actions={
        <ExportTrail
          run={(f) => call((panel: Panel) => panel["audit.export"]({ orgId, ...f }))}
          filters={{
            ...(request.action === undefined ? {} : { action: request.action }),
            ...(request.from === undefined ? {} : { from: request.from }),
          }}
        />
      }
    >
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        <ActivityStats stats={stats} />
        <div className="flex flex-wrap gap-2">
          <FilterSelect
            label="Person"
            value={filters.person}
            onChange={(v) => set({ person: v })}
            options={optionsOf(all.events, "actor")}
            anyLabel="Everyone"
          />
          <FilterSelect
            label="Action"
            value={filters.action}
            onChange={(v) => set({ action: v })}
            options={optionsOf(all.events, "action")}
            anyLabel="All actions"
          />
          <FilterSelect
            label="Resource"
            value={filters.resource}
            onChange={(v) => set({ resource: v })}
            options={optionsOf(all.events, "target")}
            anyLabel="Any resource"
          />
          <FilterSelect
            label="Result"
            value={filters.result}
            onChange={(v) => set({ result: v })}
            options={optionsOf(all.events, "outcome")}
            anyLabel="Any result"
          />
          <Select
            value={filters.period}
            onValueChange={(v) => {
              const period = choiceOf(PERIODS, v);
              if (period !== undefined) set({ period });
            }}
          >
            <SelectTrigger aria-label="Period">
              <SelectValue>{PERIOD_LABEL[filters.period]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((p) => (
                <SelectItem key={p} value={p}>
                  {PERIOD_LABEL[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {shown.isPending && (
          <p className="py-10 text-center text-body text-text-muted">Loading activity…</p>
        )}
        {shown.error && <ErrorNotice error={shown.error} />}
        {shown.isSuccess && groups.length === 0 && (
          <ActivityEmpty
            filtered={filtered}
            canWiden={filters.period !== "all"}
            onShowAll={() => set({ period: "all" })}
          />
        )}
        <ActivityList groups={groups} />
        {shown.loadingMore && <p className="text-small text-text-dim">Loading older events…</p>}
      </div>
    </AppShell>
  );
}

// Events, Deploys, Denied and Secret reveals of the selected period. Only Denied takes colour, and only above zero.
export function ActivityStats({ stats }: { stats: TrailStats | undefined }) {
  const value = (n: number | undefined) => n ?? "…";
  return (
    <div className="grid grid-cols-4 gap-2.5">
      <StatTile label="Events" value={value(stats?.events)} />
      <StatTile label="Deploys" value={value(stats?.deploys)} />
      <StatTile
        label="Denied"
        value={value(stats?.denied)}
        tone={(stats?.denied ?? 0) > 0 ? "danger" : "neutral"}
      />
      <StatTile label="Secret reveals" value={value(stats?.reveals)} />
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  anyLabel,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: ReadonlyArray<string>;
  anyLabel: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue>{value === ANY ? anyLabel : value}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>{anyLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// No event to show (S20): the organization has none yet, or none matches the filters, with the way to widen them.
export function ActivityEmpty({
  filtered,
  canWiden,
  onShowAll,
}: {
  filtered: boolean;
  canWiden: boolean;
  onShowAll: () => void;
}) {
  return (
    <EmptyState
      icon={<IconListSearch size={20} stroke={1.8} />}
      title={filtered ? "Nothing matches these filters" : "No activity yet"}
      hint={
        !filtered
          ? "The organization has no recorded activity yet. Deploys, domain changes and secret reveals appear here as they happen."
          : "No event in this period matches the filters. Widen the period or clear a filter."
      }
      action={
        canWiden && filtered ? (
          <Button tone="secondary" size="sm" onClick={onShowAll}>
            Show all time
          </Button>
        ) : undefined
      }
    />
  );
}
