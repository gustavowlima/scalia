import { expect, test } from "bun:test";
import type { LogEntry } from "@/features/logs/buffer";
import { resumeFrom } from "@/features/logs/buffer";

// 002-web FR-023 / FR-014: a reconnected tail resumes after the last sequence number the screen received, for the one replica
// the filter names. Sequence numbers are per replica, so without a replica filter the resume falls back to the time.
const entry = (overrides: Partial<LogEntry> = {}): LogEntry => ({
  serviceId: "svc_web",
  releaseNumber: 3,
  replicaId: "rel-0",
  at: "2026-11-28T10:00:02.000Z",
  line: "second",
  seq: 2,
  ...overrides,
});

test("a reconnect with a replica filter resumes after the last sequence seen, not from its time", () => {
  const last = entry({ seq: 7, at: "2026-11-28T10:00:02.000Z" });
  expect(resumeFrom(last, "2026-11-28T09:00:00.000Z", "rel-0")).toEqual({ after: 7 });
});

test("a line that shares the last time is not repeated: the sequence, not the time, is the cursor", () => {
  // Two lines at the same time: the time-based resume would send both again, the sequence resume sends neither.
  const last = entry({ seq: 8, at: "2026-11-28T10:00:02.000Z" });
  const resume = resumeFrom(last, "2026-11-28T09:00:00.000Z", "rel-0");
  expect("after" in resume && resume.after).toBe(8);
  expect("since" in resume).toBe(false);
});

test("without a replica filter the resume uses the last time, since a sequence means nothing across replicas", () => {
  const last = entry({ seq: 7, at: "2026-11-28T10:00:05.000Z" });
  expect(resumeFrom(last, "2026-11-28T09:00:00.000Z", undefined)).toEqual({
    since: "2026-11-28T10:00:05.000Z",
  });
});

test("a line without a sequence (an older panel) resumes from its time", () => {
  // No seq key at all: an older panel sends lines without one.
  const last: LogEntry = {
    serviceId: "svc_web",
    releaseNumber: 3,
    replicaId: "rel-0",
    at: "2026-11-28T10:00:05.000Z",
    line: "older",
  };
  expect(resumeFrom(last, "2026-11-28T09:00:00.000Z", "rel-0")).toEqual({
    since: "2026-11-28T10:00:05.000Z",
  });
});

test("before any line arrived, the resume starts from the history's since", () => {
  expect(resumeFrom(undefined, "2026-11-28T09:00:00.000Z", "rel-0")).toEqual({
    since: "2026-11-28T09:00:00.000Z",
  });
});
