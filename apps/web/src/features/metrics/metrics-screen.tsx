import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNotice } from "@/components";
import { ServiceViewSwitch } from "@/features/logs/service-views";
import { MetricChartCard, type MetricState, replicasOf } from "@/features/metrics/metric-card";
import { type Period, PeriodToggle, periodWindow } from "@/features/metrics/periods";
import { ServiceShell } from "@/features/services/service-shell";
import type { ServiceScope } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

// Phase 1 series (C-08): CPU, memory and requests. The store answers one line per replica (MetricPoint.replica), drawn
// as one line each, with the replicas named once in the legend under the cards (specs/web-closing FR-007).
const SERIES = [
  {
    series: "cpu",
    title: "CPU per replica",
    subtitle: "% of one vCPU",
    format: (v: number) => `${Math.round(v)}%`,
  },
  {
    series: "memory",
    title: "Memory per replica",
    subtitle: "resident memory",
    format: (v: number) => `${Math.round(v)} MiB`,
  },
  {
    series: "requests",
    title: "Requests per second",
    subtitle: "all replicas",
    format: (v: number) => `${v.toFixed(1)}/s`,
  },
] as const;

// S09 Metrics (ZBI7jhSkUT): the service's charts over 1 h, 24 h, 7 days or 30 days (FR-023). When every series fails
// for the same reason (no metrics store), the page says it once and the cards keep their place.
export function MetricsScreen({ scope }: { scope: ServiceScope }) {
  const [period, setPeriod] = useState<Period>("24h");
  return (
    <ServiceShell scope={scope} current="logs" width="wide">
      {() => (
        <div className="flex w-full flex-col gap-2.5 pb-[22px]">
          <div className="flex flex-wrap items-center gap-2">
            <ServiceViewSwitch scope={scope} active="metrics" />
            <span className="flex-1" />
            <PeriodToggle value={period} onChange={setPeriod} />
          </div>
          <MetricCards serviceId={scope.service.id} period={period} />
        </div>
      )}
    </ServiceShell>
  );
}

function MetricCards({ serviceId, period }: { serviceId: string; period: Period }) {
  // Fixed per render of a period: the query key holds the period, not the times, so it stays stable while open.
  const span = periodWindow(period, Date.now());
  const results = useQueries({
    queries: SERIES.map((s) => ({
      ...rpcQuery(["metrics.query", serviceId, s.series, period], (panel: Panel) =>
        panel["metrics.query"]({ serviceId, series: s.series, from: span.from, to: span.to }),
      ),
      retry: false,
      refetchInterval: 60_000,
    })),
  });
  const states: ReadonlyArray<MetricState> = results.map((q) =>
    q.isPending
      ? { status: "loading" }
      : q.isError
        ? { status: "error", error: toUiError(q.error) }
        : { status: "ok", points: q.data },
  );
  const shared = sharedError(states);
  const replicas = replicasOf(states);
  const colors = new Map(replicas.map((r) => [r.id, r.color]));
  return (
    <>
      {shared && <ErrorNotice error={shared} />}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {SERIES.map((s, i) => (
          <MetricChartCard
            key={s.series}
            title={s.title}
            subtitle={s.subtitle}
            range={{ from: Date.parse(span.from), to: Date.parse(span.to) }}
            state={shared ? { status: "unavailable" } : (states[i] ?? { status: "loading" })}
            format={s.format}
            colors={colors}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-small text-text-muted">
        {replicas.map((r) => (
          <span key={r.id} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: r.color }} />
            {r.label}
          </span>
        ))}
        <span className="ml-auto">Kept for 30 days</span>
      </div>
    </>
  );
}

// The one error every card failed with (same tag, cause and fix), shown once for the page.
export const sharedError = (states: ReadonlyArray<MetricState>): UiError | undefined => {
  const errors = states.flatMap((s) => (s.status === "error" ? [s.error] : []));
  const first = errors[0];
  if (first === undefined || errors.length < 2 || errors.length !== states.length) return undefined;
  const same = errors.every(
    (e) => e.tag === first.tag && e.cause === first.cause && e.fix === first.fix,
  );
  return same ? first : undefined;
};
