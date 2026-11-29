import { useState } from "react";
import { AppShell } from "@/components";
import { ServiceViewSwitch } from "@/features/logs/service-views";
import { ServiceMetricCard } from "@/features/metrics/metric-card";
import { type Period, PeriodToggle } from "@/features/metrics/periods";
import type { ServiceScope } from "@/lib/scope";

// Phase 1 series (C-08): CPU, memory and requests. The metrics store answers per service; a per-replica split is not
// in the MetricPoint contract yet, so the cards show the whole service.
const SERIES = [
  {
    series: "cpu",
    title: "CPU",
    subtitle: "all replicas, % of one vCPU",
    format: (v: number) => `${Math.round(v)}%`,
  },
  {
    series: "memory",
    title: "Memory",
    subtitle: "all replicas",
    format: (v: number) => `${Math.round(v)} MiB`,
  },
  {
    series: "requests",
    title: "Requests per second",
    subtitle: "all replicas",
    format: (v: number) => `${v.toFixed(1)}/s`,
  },
] as const;

// S09 Metrics (ZBI7jhSkUT): the service's charts over 1 h, 24 h, 7 days or 30 days (FR-023).
export function MetricsScreen({ scope }: { scope: ServiceScope }) {
  const [period, setPeriod] = useState<Period>("24h");
  return (
    <AppShell
      current="projects"
      width="wide"
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      title={scope.service.name}
    >
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        <div className="flex flex-wrap items-center gap-2">
          <ServiceViewSwitch scope={scope} active="metrics" />
          <span className="flex-1" />
          <PeriodToggle value={period} onChange={setPeriod} />
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {SERIES.map((s) => (
            <ServiceMetricCard
              key={s.series}
              serviceId={scope.service.id}
              series={s.series}
              period={period}
              title={s.title}
              subtitle={s.subtitle}
              format={s.format}
            />
          ))}
        </div>
        <p className="text-small text-text-dim">Metrics are kept for 30 days.</p>
      </div>
    </AppShell>
  );
}
