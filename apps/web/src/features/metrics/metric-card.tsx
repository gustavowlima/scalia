import type { MetricPoint } from "@scalia/contracts";
import { useQuery } from "@tanstack/react-query";
import { AreaChart, type ChartRange } from "@/components/area-chart";
import { ErrorNotice } from "@/components/states";
import { type Period, periodWindow } from "@/features/metrics/periods";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

export type MetricState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: UiError }
  | { readonly status: "ok"; readonly points: ReadonlyArray<typeof MetricPoint.Type> };

// One metric card (FR-023). An error is shown with its cause and fix in place of the chart, never a blank card.
export function MetricChartCard({
  title,
  subtitle,
  range,
  state,
  format,
}: {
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
      {state.status === "ok" && (
        <AreaChart
          ariaLabel={title}
          range={range}
          format={format}
          series={[
            {
              label: title,
              points: state.points.map((p) => ({ at: Date.parse(p.at), value: p.value })),
            },
          ]}
        />
      )}
    </section>
  );
}

// A service series over the chosen period (metrics.query, service scope). `now` is fixed per period so the query
// key stays stable while the card is open.
export function ServiceMetricCard({
  serviceId,
  series,
  period,
  title,
  subtitle,
  format,
}: {
  serviceId: string;
  series: string;
  period: Period;
  title: string;
  subtitle: string;
  format?: ((value: number) => string) | undefined;
}) {
  const span = periodWindow(period, Date.now());
  const query = useQuery({
    ...rpcQuery(["metrics.query", serviceId, series, period], (panel: Panel) =>
      panel["metrics.query"]({ serviceId, series, from: span.from, to: span.to }),
    ),
    retry: false,
    refetchInterval: 60_000,
  });
  const state: MetricState = query.isPending
    ? { status: "loading" }
    : query.isError
      ? { status: "error", error: toUiError(query.error) }
      : { status: "ok", points: query.data };
  return (
    <MetricChartCard
      title={title}
      subtitle={subtitle}
      range={{ from: Date.parse(span.from), to: Date.parse(span.to) }}
      state={state}
      format={format}
    />
  );
}
