import type { LogLine } from "@scalia/contracts";

// What the logs screen keeps in memory. SC-005 and RNF-22: the screen keeps up with 1,000 lines per second. Above
// that rate, or past the buffer size, the oldest lines go and the screen says how many (ADR-034, FR-023).
export const RATE_LIMIT = 1000;
// ponytail: fixed ceiling for the DOM and memory; the list only renders what fits the viewport anyway.
export const MAX_LINES = 2000;

export type LogEntry = typeof LogLine.Type;

export type LogBuffer = {
  readonly lines: ReadonlyArray<LogEntry>;
  // Lines dropped since the screen opened (or the filter last changed), shown as a notice.
  readonly dropped: number;
  // Arrival times (ms) of the lines in the last second, to tell a fast stream from a busy one.
  readonly arrivals: ReadonlyArray<number>;
};

export const emptyBuffer: LogBuffer = { lines: [], dropped: 0, arrivals: [] };

const same = (a: LogEntry, b: LogEntry) =>
  a.at === b.at &&
  a.replicaId === b.replicaId &&
  a.line === b.line &&
  a.releaseNumber === b.releaseNumber;

// Adds a batch in arrival order. A line equal to the last kept one is skipped: a resumed stream may send it again
// (the resume point is the last `at`, so lines with the same timestamp can repeat).
export const admit = (
  buf: LogBuffer,
  incoming: ReadonlyArray<LogEntry>,
  now: number,
): LogBuffer => {
  const arrivals = [...buf.arrivals.filter((t) => now - t < 1000), ...incoming.map(() => now)];
  const lines = [...buf.lines];
  for (const entry of incoming) {
    const last = lines.at(-1);
    if (last !== undefined && same(last, entry)) continue;
    lines.push(entry);
  }
  const over = Math.max(0, lines.length - MAX_LINES);
  return {
    lines: over > 0 ? lines.slice(over) : lines,
    dropped: buf.dropped + over,
    arrivals,
  };
};

export const isTooFast = (buf: LogBuffer): boolean => buf.arrivals.length > RATE_LIMIT;

// Where a reconnected tail resumes. With the last line's sequence and a replica filter, it resumes exactly after that line
// (sequence numbers are per replica, so the filter is needed). Otherwise it resumes from the last line's time, or from `since`
// when no line came yet. The time path can repeat lines that share the last time; the sequence path cannot.
export const resumeFrom = (
  last: LogEntry | undefined,
  since: string,
  replicaId: string | undefined,
): { readonly after: number } | { readonly since: string } =>
  replicaId !== undefined && last?.seq !== undefined
    ? { after: last.seq }
    : { since: last?.at ?? since };
