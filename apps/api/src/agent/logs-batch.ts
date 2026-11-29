// The panel's side of agent.logs (ADR-034, 002-web FR-023): the lines of a pushed batch the panel has not taken yet. The
// agent numbers each replica's lines (fromSeq, then one number per line). A batch the agent sends again after a lost reply
// repeats numbers this connection already took, so those leading lines are skipped and never stored twice. The taken
// numbers live per connection: a new connection starts from nothing, so a batch that reached the panel before the drop and
// is sent again on the next connection can store its lines twice. That is the one duplicate this design allows.

import type { AgentLogLine } from "@scalia/contracts";

// The losses a batch reports before its lines: `dropped` lines the agent cut before it sent them (exact), and `missed`, true
// when lines were lost whose number is unknown (a gap between two reads of the replica's log).
export type Loss = { readonly dropped: number; readonly missed: boolean };

// Pure: how many leading lines of a batch are already taken. `taken` is the next number this connection expects for the
// replica, or undefined when the connection has taken none of it yet.
export const skippedLines = (taken: number | undefined, fromSeq: number, count: number): number =>
  taken === undefined ? 0 : Math.max(0, Math.min(count, taken - fromSeq));

// Pure: the marker the panel stores before a batch that carries a loss. It is a line of its own, so logs.query and logs.tail
// return it in order with the lines, and the web contract (LogLine) needs no new field. An unknown loss is never given a
// number: a count the agent does not know would be a false statement.
export const lossMarkerLine = ({ dropped, missed }: Loss, at: string): AgentLogLine => ({
  at,
  line: missed
    ? "[some log lines were missed; the exact number is unknown: the replica logged more than the agent could read between two reads]"
    : `[${dropped} log ${dropped === 1 ? "line is" : "lines are"} missing before this point: the agent's window was full, or a log read could not keep up]`,
});

// Pure: the lines of a batch to store, with the marker first when the batch carries a loss. A batch with leading lines
// already taken (`skipped` > 0) was stored with its loss on the first send, so no second marker is stored: a loss that grew
// between the lost reply and the resend is not shown. The agent acknowledges a loss only after a reply, so the loss of a
// resend is the same unless new lines were lost in between.
export const linesToStore = (
  taken: number | undefined,
  fromSeq: number,
  lines: ReadonlyArray<AgentLogLine>,
  loss: Loss,
): ReadonlyArray<AgentLogLine> => {
  const skipped = skippedLines(taken, fromSeq, lines.length);
  const fresh = lines.slice(skipped);
  const first = fresh[0];
  if ((loss.dropped === 0 && !loss.missed) || skipped > 0 || first === undefined) return fresh;
  return [lossMarkerLine(loss, first.at), ...fresh];
};
