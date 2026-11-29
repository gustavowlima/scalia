import { Progress as ProgressPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Meter bar: neutral below the limit, orange from 60%, red from 80%. Colour comes from the threshold only.
export const meterTone = (percent: number) =>
  percent >= 80 ? "danger" : percent >= 60 ? "warning" : "neutral";

const fill = { neutral: "bg-text-dim", warning: "bg-warning", danger: "bg-danger" } as const;

export function Progress({
  className,
  value = 0,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & { value?: number }) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn("relative h-1.5 overflow-hidden rounded-[3px] bg-meter-track", className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-tone={meterTone(value)}
        className={cn("h-full rounded-[3px]", fill[meterTone(value)])}
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </ProgressPrimitive.Root>
  );
}
