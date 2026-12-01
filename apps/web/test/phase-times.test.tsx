import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { OperationPhases, phaseSeconds } from "@/components/states";

afterEach(cleanup);

const phases = [
  { name: "scaling_new", label: "Starting new replicas" },
  { name: "health_wait", label: "Waiting for health checks" },
];
const times = {
  scaling_new: "2026-12-01T10:00:00.000Z",
  health_wait: "2026-12-01T10:00:12.000Z",
  rolling_back: "2026-12-01T10:01:00.000Z",
};

test("a phase lasts until the next phase of the operation began, rolling_back included @002-web @phase-times", () => {
  expect(phaseSeconds(times, "scaling_new")).toBe(12);
  expect(phaseSeconds(times, "health_wait")).toBe(48);
});

test("the newest phase, and a panel that sent no times, show no duration @002-web @phase-times", () => {
  expect(phaseSeconds(times, "rolling_back")).toBeUndefined();
  expect(phaseSeconds(undefined, "scaling_new")).toBeUndefined();
});

test("the phase list names how long each finished phase took @002-web @phase-times", () => {
  render(<OperationPhases phases={phases} current="health_wait" failed times={times} />);
  expect(screen.getByText("12 s")).toBeTruthy();
  expect(screen.getByText("48 s")).toBeTruthy();
});
