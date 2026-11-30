import type { MetricPoint } from "@scalia/contracts";
import { AreaChart, type ChartRange } from "@/components/area-chart";
import { ErrorNotice } from "@/components/states";
import { replicaLabel } from "@/features/logs/live-lines";
import type { UiError } from "@/rpc/errors";

const SERIES_COLORS = ["var(--color-series-1)", "var(--color-series-2)", "var(--color-series-3)"];

// The replicas named in the points, in a fixed order, so a replica keeps its colour across cards and in the legend.
export const replicasOf = (
  states: ReadonlyArray<MetricState>,
): ReadonlyArray<{ readonly id: string; readonly label: string; readonly color: string }> =>
  [
    ...new Set(
      states.flatMap((s) =>
        s.status === "ok"
          ? s.points.flatMap((p) => (p.replica === undefined ? [] : [p.replica]))
          : [],
      ),
    ),
  ]
    .sort()
    .map((id, i) => ({
      id,
      label: `replica ${replicaLabel(id)}`,
      color: SERIES_COLORS[i % SERIES_COLORS.length] ?? "var(--color-series-1)",
    }));

// One line per replica (ZBI7jhSkUT, "CPU per replica"); points without a replica make one line under the card's title.
const linesOf = (
  title: string,
  points: ReadonlyArray<typeof MetricPoint.Type>,
  colors: ReadonlyMap<string, string>,
) => {
  const byReplica = Map.groupBy(points, (p) => p.replica ?? "");
  return [...byReplica.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([replica, line]) => {
      const color = colors.get(replica);
      return {
        label: replica === "" ? title : `replica ${replicaLabel(replica)}`,
        points: line.map((p) => ({ at: Date.parse(p.at), value: p.value })),
        ...(color === undefined ? {} : { color }),
      };
    });
};

export type MetricState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: UiError }
  // The page shows the one cause every card shares, so the card keeps only the chart's place.
  | { readonly status: "unavailable" }
  | { readonly status: "ok"; readonly points: ReadonlyArray<typeof MetricPoint.Type> };

// One metric card (FR-023). An error is shown with its cause and fix in place of the chart, never a blank card.
export function MetricChartCard({
  title,
  subtitle,
  range,
  state,
  format,
  colors = new Map(),
}: {
  // The replica colours the page's legend uses (replicasOf).
  colors?: ReadonlyMap<string, string>;
  title: string;
  subtitle: string;
  range: ChartRange;
  state: MetricState;
  format?: ((value: number) => string) | undefined;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5 rounded-card border border-border bg-card px-4 pt-3.5 pb-2.5">
      <div>
        <h2 className="text-[13px] font-semibold text-text">{title}</h2>
        <p className="text-small text-text-muted">{subtitle}</p>
      </div>
      {state.status === "loading" && (
        <p className="flex h-[120px] items-center justify-center text-small text-text-muted">
          Loading…
        </p>
      )}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {state.status === "unavailable" && (
        <p className="flex h-[120px] items-center justify-center rounded-field bg-fill-faint text-small text-text-muted">
          No chart to show.
        </p>
      )}
      {state.status === "ok" && (
        <AreaChart
          ariaLabel={title}
          range={range}
          format={format}
          series={linesOf(title, state.points, colors)}
        />
      )}
    </section>
  );
}
