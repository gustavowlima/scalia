// Sync session state for agent.sync (T028, ADR-009, spike D3). Each panel event carries a number that counts up
// by one. The agent acknowledges an event only after it has processed it, so a drop resumes from the first
// unacknowledged number. A desired-state version is applied only when it is newer than the stored one.
// The Effect RPC stream frames messages itself; the line framing in exec/agent-exec.ts is not reused here.

import type { DesiredState, Refusal, Result } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

export type SyncState = {
  // Highest event number the agent has acknowledged; 0 before the first event.
  readonly lastAcked: number;
  // Event recorded but not yet acknowledged, if any.
  readonly pending: number | undefined;
  readonly desired: DesiredState | undefined;
};

export type SyncRefusal = Refusal<
  | "invalid-event-number"
  | "duplicate-event"
  | "event-gap"
  | "ack-backward"
  | "ack-unrecorded"
  | "invalid-desired-version"
  | "stale-desired"
>;

export type DesiredOutcome = {
  readonly outcome: "applied" | "skipped";
  readonly state: SyncState;
};

export const newSyncState: SyncState = { lastAcked: 0, pending: undefined, desired: undefined };

const isEventNumber = (n: number): boolean => Number.isSafeInteger(n) && n >= 1;

export const recordEvent = (state: SyncState, n: number): Result<SyncState, SyncRefusal> => {
  if (!isEventNumber(n))
    return fail(
      "invalid-event-number",
      `event number ${n} is not a positive integer`,
      "event numbers start at 1 and count up by one",
    );
  const expected = state.lastAcked + 1;
  if (n < expected || n === state.pending)
    return fail(
      "duplicate-event",
      `event ${n} was already seen`,
      `resume from event ${expected}; the panel must not resend acknowledged events`,
    );
  if (n > expected)
    return fail(
      "event-gap",
      `expected event ${expected} but got ${n}`,
      `resend from event ${expected}`,
    );
  return { ok: true, value: { ...state, pending: n } };
};

// ponytail: acks are one event at a time (record, process, ack). A batched ack needs a range check, add it when throughput needs it.
export const ack = (state: SyncState, n: number): Result<SyncState, SyncRefusal> => {
  if (n < state.lastAcked)
    return fail(
      "ack-backward",
      `ack ${n} is behind the acknowledged event ${state.lastAcked}`,
      "acks only move forward; keep the highest acknowledged number",
    );
  if (n === state.lastAcked) return { ok: true, value: state };
  if (n !== state.pending)
    return fail(
      "ack-unrecorded",
      `event ${n} was not recorded`,
      `record event ${n} before acknowledging it`,
    );
  return { ok: true, value: { ...state, lastAcked: n, pending: undefined } };
};

// Called when the socket drops: the recorded-but-unacknowledged event is forgotten, so the panel resends it.
export const disconnect = (state: SyncState): SyncState => ({ ...state, pending: undefined });

// The first event number the panel must resend after a drop.
export const resumeFrom = (state: SyncState): number => state.lastAcked + 1;

export const applyDesired = (
  state: SyncState,
  desired: DesiredState,
): Result<DesiredOutcome, SyncRefusal> => {
  if (!Number.isSafeInteger(desired.version) || desired.version < 1)
    return fail(
      "invalid-desired-version",
      `desired version ${desired.version} is not a positive integer`,
      "the panel must send versions starting at 1",
    );
  const stored = state.desired?.version ?? 0;
  if (desired.version === stored) return { ok: true, value: { outcome: "skipped", state } };
  if (desired.version < stored)
    return fail(
      "stale-desired",
      `desired version ${desired.version} is older than the stored version ${stored}`,
      "keep the stored state; the panel must send a version greater than the stored one",
    );
  return { ok: true, value: { outcome: "applied", state: { ...state, desired } } };
};
