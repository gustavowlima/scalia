import { Segmented, SegmentedItem } from "@/components";
import { choiceOf } from "@/lib/choice";

// C-08: the periods a chart can show. 1 h, 24 h, 7 days, 30 days (FR-023 and the frame).
export type Period = "1h" | "24h" | "7d" | "30d";

const HOUR = 60 * 60 * 1000;
const LENGTH: Record<Period, number> = {
  "1h": HOUR,
  "24h": 24 * HOUR,
  "7d": 7 * 24 * HOUR,
  "30d": 30 * 24 * HOUR,
};

export const PERIODS: ReadonlyArray<{ readonly value: Period; readonly label: string }> = [
  { value: "1h", label: "1 h" },
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];
const PERIOD_VALUES: ReadonlyArray<Period> = PERIODS.map((p) => p.value);

// The window a period asks for, ending at `now`, as the ISO times metrics.query takes.
export const periodWindow = (period: Period, now: number): { from: string; to: string } => ({
  from: new Date(now - LENGTH[period]).toISOString(),
  to: new Date(now).toISOString(),
});

export function PeriodToggle({
  value,
  onChange,
}: {
  value: Period;
  onChange: (period: Period) => void;
}) {
  return (
    <Segmented
      aria-label="Period"
      value={value}
      onValueChange={(v) => {
        const next = choiceOf(PERIOD_VALUES, v);
        if (next !== undefined) onChange(next);
      }}
    >
      {PERIODS.map((p) => (
        <SegmentedItem key={p.value} value={p.value}>
          {p.label}
        </SegmentedItem>
      ))}
    </Segmented>
  );
}
