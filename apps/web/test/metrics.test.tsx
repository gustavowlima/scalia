import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AreaChart } from "@/components/area-chart";
import { MetricChartCard } from "@/features/metrics/metric-card";
import { PeriodToggle, periodWindow } from "@/features/metrics/periods";

afterEach(cleanup);

const NOW = Date.UTC(2026, 10, 27, 15, 0, 0);

test("each period reads the window it names, ending now @002-web @FR-023", () => {
  const hour = 60 * 60 * 1000;
  const window = (p: "1h" | "24h" | "7d" | "30d") => {
    const w = periodWindow(p, NOW);
    return Date.parse(w.to) - Date.parse(w.from);
  };
  expect(Date.parse(periodWindow("1h", NOW).to)).toBe(NOW);
  expect(window("1h")).toBe(hour);
  expect(window("24h")).toBe(24 * hour);
  expect(window("7d")).toBe(7 * 24 * hour);
  expect(window("30d")).toBe(30 * 24 * hour);
});

test("the period control offers 1 h, 24 h, 7 days and 30 days and reports the choice @002-web @FR-023", () => {
  const picked: string[] = [];
  render(<PeriodToggle value="24h" onChange={(p) => picked.push(p)} />);
  expect(screen.getByRole("radio", { name: "1 h" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "24 h" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "7 days" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
  expect(picked).toEqual(["30d"]);
});

test("a chart shows the current value and the limit it must stay under @002-web @FR-023", () => {
  render(
    <AreaChart
      ariaLabel="CPU"
      range={{ from: NOW - 3600_000, to: NOW }}
      limit={100}
      series={[
        {
          label: "CPU",
          points: [
            { at: NOW - 3600_000, value: 20 },
            { at: NOW, value: 42 },
          ],
        },
      ]}
    />,
  );
  expect(screen.getByText("42")).toBeTruthy();
  expect(screen.getByText("of 100 limit")).toBeTruthy();
  expect(screen.getByRole("img", { name: "CPU" })).toBeTruthy();
});

test("a chart with fewer than two points says there is no data, it is not blank @002-web @FR-023", () => {
  render(
    <AreaChart
      ariaLabel="Memory"
      range={{ from: NOW - 3600_000, to: NOW }}
      series={[{ label: "m", points: [] }]}
    />,
  );
  expect(screen.getByText("No data for this period yet.")).toBeTruthy();
});

test("a metric the panel cannot answer shows the cause and the fix, not an empty chart @002-web @FR-023", () => {
  render(
    <MetricChartCard
      title="CPU"
      subtitle="all replicas"
      range={{ from: NOW - 3600_000, to: NOW }}
      state={{
        status: "error",
        error: {
          tag: "NotImplemented",
          cause: 'metrics.query: no metrics store is connected for series "cpu".',
          fix: "Connect the metrics store and read the series with this query",
        },
      }}
    />,
  );
  expect(screen.getByText(/no metrics store is connected/)).toBeTruthy();
  expect(screen.getByText(/Connect the metrics store/)).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

test("a loaded metric draws its series under its title @002-web @FR-023", () => {
  render(
    <MetricChartCard
      title="Requests per second"
      subtitle="all replicas"
      range={{ from: NOW - 3600_000, to: NOW }}
      state={{
        status: "ok",
        points: [
          { at: "2026-11-27T14:00:00.000Z", value: 3 },
          { at: "2026-11-27T14:30:00.000Z", value: 9 },
        ],
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Requests per second" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Requests per second" })).toBeTruthy();
});
