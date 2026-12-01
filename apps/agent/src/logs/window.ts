// The agent's window of each replica's log lines (ADR-034, 002-web FR-023): the newest LOG_WINDOW_LINES lines, in memory
// only, never written. A line gets the replica's next sequence number when it enters the window. The push (net/logs-push.ts)
// sends the lines after the last sequence number the panel acknowledged, so a batch whose reply was lost is sent again from
// here. A line that leaves the window before it was sent is lost: a burst the push cannot keep up with is cut, and the
// window counts the cut lines (`lost`). The count rides with the next batch as `dropped`, so the panel can show a marker.
// A gap in the reads of a follower (logs/follow.ts) is a loss of unknown size: the window counts gaps (`missed`), never lines.

import { Context, Effect, Layer, Ref } from "effect";

export const LOG_WINDOW_LINES = 1000;

export type WindowLine = {
  readonly seq: number;
  // When the agent read the line (ms since the epoch): a batch that waits for its time is sent once it is old enough.
  readonly readAt: number;
  readonly at: string;
  readonly line: string;
};

export type ReplicaWindow = {
  readonly lines: ReadonlyArray<WindowLine>;
  readonly nextSeq: number;
  readonly pushedSeq: number;
  // Lines the panel will never get from this window (cut before they were sent): cumulative, exact.
  readonly lost: number;
  // The part of `lost` that a batch has carried to the panel and the panel acknowledged: cumulative.
  readonly reported: number;
  // Gaps in a log read (lines missed in a way that cannot be counted): cumulative number of gaps, not of lines.
  readonly missed: number;
  // The part of `missed` that a batch has carried to the panel and the panel acknowledged: cumulative.
  readonly missedReported: number;
};

export const EMPTY_WINDOW: ReplicaWindow = {
  lines: [],
  nextSeq: 1,
  pushedSeq: 0,
  lost: 0,
  reported: 0,
  missed: 0,
  missedReported: 0,
};

// Pure: the window with `entries` appended, numbered on from nextSeq, and only the newest LOG_WINDOW_LINES kept. A line cut
// before the panel acknowledged it counts as lost; a line the panel already holds does not.
export const appendLines = (
  window: ReplicaWindow,
  entries: ReadonlyArray<{ readonly at: string; readonly line: string }>,
  readAt: number,
): ReplicaWindow => {
  const added = entries.map((entry, index) => ({
    seq: window.nextSeq + index,
    readAt,
    at: entry.at,
    line: entry.line,
  }));
  const all = [...window.lines, ...added];
  const cut = all.slice(0, Math.max(0, all.length - LOG_WINDOW_LINES));
  const unsent = cut.filter((line) => line.seq > window.pushedSeq).length;
  return {
    ...window,
    nextSeq: window.nextSeq + added.length,
    lines: all.slice(-LOG_WINDOW_LINES),
    lost: window.lost + unsent,
  };
};

// Pure: the lines the panel has not acknowledged, oldest first, at most `max`.
export const pendingLines = (window: ReplicaWindow, max: number): ReadonlyArray<WindowLine> =>
  window.lines.filter((line) => line.seq > window.pushedSeq).slice(0, max);

// Pure: the window after the panel acknowledged every line up to `seq`, and the `reported` lost lines and `missed` gaps the
// acknowledged batch carried.
export const acknowledged = (
  window: ReplicaWindow,
  seq: number,
  reported: number,
  missed = 0,
): ReplicaWindow => ({
  ...window,
  pushedSeq: Math.max(window.pushedSeq, seq),
  reported: window.reported + reported,
  missedReported: window.missedReported + missed,
});

// Pure: whether the window still holds a loss the panel has not been told about.
const hasUnreported = (window: ReplicaWindow): boolean =>
  window.lost > window.reported || window.missed > window.missedReported;

// The state of all windows. A released replica keeps its numbering in `floors`: when it is added again, its lines go on from
// the number the panel last saw, so the panel never gets two lines with one number on the same connection.
type State = {
  readonly windows: ReadonlyMap<string, ReplicaWindow>;
  readonly floors: ReadonlyMap<string, number>;
};

export class LogWindows extends Context.Service<
  LogWindows,
  {
    readonly append: (
      replicaId: string,
      entries: ReadonlyArray<{ readonly at: string; readonly line: string }>,
    ) => Effect.Effect<void>;
    readonly pending: (replicaId: string, max: number) => Effect.Effect<ReadonlyArray<WindowLine>>;
    // The exact lost lines not yet acknowledged by the panel: the count the next batch carries.
    readonly unreported: (replicaId: string) => Effect.Effect<number>;
    // The gaps not yet acknowledged by the panel (lines missed in a way whose number is unknown): the count the next batch carries.
    readonly unreportedMissed: (replicaId: string) => Effect.Effect<number>;
    // A read gap (logs/follow.ts): lines were missed, and their number is unknown.
    readonly missed: (replicaId: string) => Effect.Effect<void>;
    // `reported` and `missed` are what the acknowledged batch carried (what `unreported` and `unreportedMissed` gave before the send).
    readonly acknowledge: (
      replicaId: string,
      seq: number,
      reported: number,
      missed?: number,
    ) => Effect.Effect<void>;
    readonly replicas: () => Effect.Effect<ReadonlyArray<string>>;
    // A new connection to the panel: every line still in a window becomes unacknowledged again, so a panel that restarted gets its
    // window back. The panel keeps what it already holds once (contracts agent.logs `session`).
    readonly resend: () => Effect.Effect<void>;
    // Drops the window of a replica that is no longer running, once the panel holds all its lines and every loss.
    readonly release: (replicaId: string) => Effect.Effect<void>;
  }
>()("agent/LogWindows", {
  make: Effect.gen(function* () {
    const state = yield* Ref.make<State>({ windows: new Map(), floors: new Map() });
    // A window that has no entry yet starts from the floor of its replica (1 for a replica never seen).
    const current = (s: State, replicaId: string): ReplicaWindow => {
      const existing = s.windows.get(replicaId);
      if (existing !== undefined) return existing;
      const next = s.floors.get(replicaId) ?? EMPTY_WINDOW.nextSeq;
      return { ...EMPTY_WINDOW, nextSeq: next, pushedSeq: next - 1 };
    };
    const update = (replicaId: string, change: (window: ReplicaWindow) => ReplicaWindow) =>
      Ref.update(state, (s) => ({
        ...s,
        windows: new Map(s.windows).set(replicaId, change(current(s, replicaId))),
      }));
    const read = (replicaId: string) =>
      Ref.get(state).pipe(Effect.map((s) => s.windows.get(replicaId) ?? current(s, replicaId)));
    return {
      append: (replicaId, entries) =>
        Effect.suspend(() => {
          const readAt = Date.now();
          return update(replicaId, (window) => appendLines(window, entries, readAt));
        }),
      pending: (replicaId, max) =>
        read(replicaId).pipe(Effect.map((window) => pendingLines(window, max))),
      unreported: (replicaId) =>
        read(replicaId).pipe(Effect.map((window) => window.lost - window.reported)),
      unreportedMissed: (replicaId) =>
        read(replicaId).pipe(Effect.map((window) => window.missed - window.missedReported)),
      missed: (replicaId) =>
        update(replicaId, (window) => ({ ...window, missed: window.missed + 1 })),
      acknowledge: (replicaId, seq, reported, missed = 0) =>
        update(replicaId, (window) => acknowledged(window, seq, reported, missed)),
      replicas: () => Ref.get(state).pipe(Effect.map((s) => [...s.windows.keys()])),
      resend: () =>
        Ref.update(state, (s) => ({
          ...s,
          windows: new Map(
            [...s.windows].map(([id, window]) => [
              id,
              { ...window, pushedSeq: (window.lines[0]?.seq ?? window.nextSeq) - 1 },
            ]),
          ),
        })),
      release: (replicaId) =>
        Ref.update(state, (s) => {
          const window = s.windows.get(replicaId);
          if (window === undefined || pendingLines(window, 1).length > 0 || hasUnreported(window))
            return s;
          const windows = new Map(s.windows);
          windows.delete(replicaId);
          return {
            windows,
            floors: new Map(s.floors).set(replicaId, window.nextSeq),
          };
        }),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
