import { cn } from "@/lib/utils";

export type ChartPoint = { readonly at: number; readonly value: number };
export type ChartSeries = {
  readonly label: string;
  readonly points: ReadonlyArray<ChartPoint>;
  // Defaults to the series palette (series-1, -2, -3) by position. Colour marks the series, never a status.
  readonly color?: string;
};
export type ChartRange = { readonly from: number; readonly to: number };

const palette = ["var(--color-series-1)", "var(--color-series-2)", "var(--color-series-3)"];
const W = 400;
const H = 120;

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// SVG area chart for any numeric series over a time range (CPU, memory, requests, server health…).
// `limit` draws a dashed line (the value the series must stay under). The value shown first is the last point of the
// first series ("current"). Axis labels are HTML, so they keep their size when the SVG scales.
export function AreaChart({
  series,
  range,
  limit,
  yMax,
  format = (v: number) => String(v),
  formatTime = clock,
  limitLabel,
  ariaLabel,
  className,
}: {
  series: ReadonlyArray<ChartSeries>;
  range: ChartRange;
  limit?: number;
  yMax?: number;
  format?: ((value: number) => string) | undefined;
  formatTime?: ((at: number) => string) | undefined;
  limitLabel?: string;
  ariaLabel: string;
  className?: string;
}) {
  const all = series.flatMap((s) => s.points);
  const span = Math.max(1, range.to - range.from);
  const top = yMax ?? Math.max(1, limit ?? 0, ...all.map((p) => p.value)) * 1.1;
  const x = (at: number) => ((at - range.from) / span) * W;
  const y = (value: number) => H - (Math.min(value, top) / top) * H;
  const current = series[0]?.points.at(-1)?.value;
  const limitY = limit === undefined ? undefined : y(limit);
  const hasData = all.length > 1;

  return (
    <figure className={cn("flex w-full flex-col gap-1.5", className)}>
      {current !== undefined && (
        <figcaption className="flex items-baseline gap-1.5 text-[13px] tabular-nums">
          <span className="font-semibold text-text">{format(current)}</span>
          {limit !== undefined && (
            <span className="text-text-muted">{limitLabel ?? `of ${format(limit)} limit`}</span>
          )}
        </figcaption>
      )}
      <div className="relative h-[120px] w-full">
        {hasData ? (
          <svg
            role="img"
            aria-label={ariaLabel}
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="size-full overflow-visible"
          >
            <g stroke="var(--color-border)" vectorEffect="non-scaling-stroke">
              {[0.25, 0.5, 0.75].map((f) => (
                <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} />
              ))}
            </g>
            {series.map((s, i) => {
              const color = s.color ?? palette[i % palette.length];
              const pts = s.points.map((p) => `${x(p.at)} ${y(p.value)}`);
              if (pts.length < 2) return null;
              const line = `M${pts.join(" L")}`;
              return (
                <g key={s.label}>
                  <path
                    d={`${line} L${x(s.points.at(-1)?.at ?? range.to)} ${H} L${x(s.points[0]?.at ?? range.from)} ${H} Z`}
                    fill={color}
                    fillOpacity={0.16}
                  />
                  <path
                    d={line}
                    fill="none"
                    stroke={color}
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            })}
            {limitY !== undefined && (
              <line
                x1={0}
                x2={W}
                y1={limitY}
                y2={limitY}
                stroke="var(--color-text-dim)"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
        ) : (
          <p className="flex size-full items-center justify-center text-small text-text-muted">
            No data for this period yet.
          </p>
        )}
      </div>
      <div className="flex justify-between text-[11px] text-text-dim tabular-nums">
        <span>{formatTime(range.from)}</span>
        <span>{formatTime(range.to)}</span>
      </div>
    </figure>
  );
}
