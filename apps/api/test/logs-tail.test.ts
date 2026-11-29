import { expect, test } from "bun:test";
import { Duration } from "effect";
import { LOG_TAIL_POLL_INTERVAL } from "@/agent/logs-tail";

// 002-web FR-023: a tail ends with its refusal at the first poll after a change of access, so the poll interval is the bound on
// that delay. The tests of logs-query.test.ts inject a fast interval; this checks the production one.
test("the production poll interval of a tail is at most 500 ms, so a refusal reaches the client within that bound", () => {
  expect(Duration.toMillis(LOG_TAIL_POLL_INTERVAL)).toBeLessThanOrEqual(500);
});
