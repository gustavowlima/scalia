import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Callout } from "@/components/feedback";
import { ErrorNotice } from "@/components/states";
import {
  admit,
  emptyBuffer,
  isTooFast,
  type LogBuffer,
  type LogEntry,
  resumeFrom,
} from "@/features/logs/buffer";
import { watch } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { resumable } from "@/rpc/stream";

// FR-014 and D-8: the live stream of one service, from the last line of the history query on. A dropped connection
// shows "reconnecting" and reopens from the last line received, so nothing is lost and nothing is repeated.
// Lines arrive in batches every 100 ms: one state write per batch, not per line (SC-005).
export function LiveLines({
  serviceId,
  releaseNumber,
  replicaId,
  history,
  since,
  search,
  onSeen,
  empty,
}: {
  serviceId: string;
  releaseNumber?: number | undefined;
  replicaId?: string | undefined;
  history: ReadonlyArray<LogEntry>;
  since: string;
  search: string;
  onSeen: (entries: ReadonlyArray<LogEntry>) => void;
  // Shown while no line is on screen, history or live: an empty history is not an empty screen once lines arrive.
  empty: ReactNode;
}) {
  const [buf, setBuf] = useState<LogBuffer>(() => admit(emptyBuffer, history, Date.now()));
  const [live, setLive] = useState(true);
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
  const pending = useRef<LogEntry[]>([]);
  const onSeenRef = useRef(onSeen);
  // Written after render, not during it: the flush timer reads the ref between renders.
  useLayoutEffect(() => {
    onSeenRef.current = onSeen;
  }, [onSeen]);

  useEffect(() => {
    const close = watch(
      (panel) =>
        resumable(
          (last: LogEntry | undefined) =>
            panel["logs.tail"]({
              serviceId,
              ...resumeFrom(last, since, replicaId),
              ...(releaseNumber === undefined ? {} : { releaseNumber }),
              ...(replicaId === undefined ? {} : { replicaId }),
            }),
          {
            onReconnecting: () => setLive(false),
            onLive: () => setLive(true),
          },
        ),
      (entry) => {
        pending.current.push(entry);
      },
      (error) => setFailure(toUiError(error)),
    );
    const timer = setInterval(() => {
      if (pending.current.length === 0) return;
      const batch = pending.current.splice(0);
      setBuf((b) => admit(b, batch, Date.now()));
      onSeenRef.current(batch);
    }, 100);
    return () => {
      close();
      clearInterval(timer);
    };
  }, [serviceId, releaseNumber, replicaId, since]);

  const lastAt = buf.lines.at(-1)?.at;
  const shown = search === "" ? buf.lines : buf.lines.filter((l) => l.line.includes(search));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {failure && <ErrorNotice error={failure} />}
      {!live && failure === undefined && <ReconnectingNotice lastAt={lastAt} />}
      {buf.dropped > 0 && (
        <Callout tone="warning">
          {buf.dropped.toLocaleString()} older lines were dropped to keep the screen responsive.
          Filter by release or replica to see fewer lines.
        </Callout>
      )}
      {isTooFast(buf) && buf.dropped === 0 && (
        <Callout tone="warning">
          More than 1,000 lines per second. Older lines will be dropped.
        </Callout>
      )}
      {buf.lines.length === 0 ? empty : <LineList lines={shown} />}
    </div>
  );
}

// S09 reconnecting (heq5DawJqO): the stream dropped and reopens from the last line received.
export function ReconnectingNotice({ lastAt }: { lastAt?: string | undefined }) {
  return (
    <Callout tone="warning">
      Connection lost. Reconnecting and resuming
      {lastAt ? ` from ${clockOf(lastAt)}` : ""}, no lines will be skipped.
    </Callout>
  );
}

// The replica's short name in a row and a filter: the index at the end of its id, two digits ("rel-1" is "01"),
// as the frame writes "r42 · 02". An id with no trailing number shows its last two characters.
export const replicaLabel = (replicaId: string): string => {
  const index = /(\d+)$/.exec(replicaId)?.[1];
  return index === undefined ? replicaId.slice(-2) : index.padStart(2, "0");
};

// One formatter for the whole screen: building a locale formatter per row is what made the flood block the page.
const clockFormat = new Intl.DateTimeFormat([], {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
// The time a line carries is the panel's string: one that does not parse shows a fixed placeholder, never the raw text.
export const UNREADABLE_CLOCK = "--:--:--";
export const clockOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? UNREADABLE_CLOCK : clockFormat.format(d);
};

const ROW = 25;
const OVERSCAN = 10;

// A windowed list: only the rows in view are in the DOM, so 2,000 lines cost the same as 20. Follows the newest line
// until the person scrolls up; scrolling back to the bottom resumes following.
export function LineList({ lines }: { lines: ReadonlyArray<LogEntry> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 480 });
  const follow = useRef(true);

  // Reads of layout (clientHeight, scrollHeight) force a layout on every update, and this list updates ten times a
  // second under a flood. The viewport height is measured on resize only, and the content height is the line count.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setScroll((s) => (s.height === el.clientHeight ? s : { ...s, height: el.clientHeight }));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = lines.length * ROW;
  }, [lines.length]);

  const first = Math.max(0, Math.floor(scroll.top / ROW) - OVERSCAN);
  const last = Math.min(lines.length, Math.ceil((scroll.top + scroll.height) / ROW) + OVERSCAN);

  return (
    <div
      ref={ref}
      role="log"
      aria-label="Log lines"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable log must be reachable by keyboard (WCAG 2.1.1)
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - ROW * 2;
        setScroll({ top: el.scrollTop, height: el.clientHeight });
      }}
      className="relative min-h-[320px] flex-1 overflow-y-auto rounded-card border border-border bg-card py-2 font-mono text-[12px]"
    >
      {lines.length === 0 ? null : (
        <div style={{ height: lines.length * ROW, position: "relative" }}>
          {lines.slice(first, last).map((entry, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are placed by their index in the virtual window
              key={first + i}
              style={{ top: (first + i) * ROW, height: ROW }}
              className="absolute inset-x-0 grid grid-cols-[92px_74px_1fr] gap-3 px-4 leading-[25px] text-text-2"
            >
              <span className="truncate text-text-dim">{clockOf(entry.at)}</span>
              <span className="truncate text-text-muted">
                r{entry.releaseNumber} · {replicaLabel(entry.replicaId)}
              </span>
              <span className="truncate whitespace-pre">{entry.line}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
