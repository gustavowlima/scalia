// The tail of a replica's log window (ADR-034, 002-web FR-023): logs.tail reads the lines the agent pushed, and keeps reading
// while the client is connected. The cursor is the hub's sequence number of the last line taken (agent/hub.ts StoredLogLine),
// so a line that shares its time with another, or an eviction between two polls, cannot make a line repeat or disappear.
// The first read of a tail starts from the client's `since` time; every later read is after the cursor.

import { Duration, Schedule } from "effect";

// The wait between two polls of a connected tail. A member removed from the project is refused at the next poll, so the
// stream ends within this interval plus the time one poll takes (its authorization check runs in every poll, see
// rpc/web-logs.ts). ponytail: each poll reads every selected window (at most LOG_WINDOW_LINES lines each) and the replica
// list from the store; a push from the hub to the open tails is the upgrade path once that load shows up in the store's metrics.
export const LOG_TAIL_POLL_INTERVAL = Duration.millis(500);
export const LOG_TAIL_POLL: Schedule.Schedule<number> = Schedule.spaced(LOG_TAIL_POLL_INTERVAL);
