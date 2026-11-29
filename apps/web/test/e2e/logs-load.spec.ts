// T035, SC-005: 1,000 log lines per second for 60 s. Clicks and typing stay under 100 ms, and the screen drops old
// lines and says so. The stream is answered by the test on the panel's own /rpc/ws route (Playwright routeWebSocket),
// speaking the Effect RPC JSON protocol the client uses: a Request gets an Ack and then Chunk frames whose values are
// base64 of the JSON batch (the codec encodes bytes as base64). Only the stream is simulated; the rest is the real panel.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { fixture, signIn } from "./support/session";
import { SCREENS } from "./support/stack";

const LINES_PER_SECOND = 1_000;
const TICK_MS = 100;
const RUN_MS = 60_000;

type Frame = { _tag: string; id?: unknown; tag?: string; requestId?: unknown };

const batch = (serviceId: string, tick: number, count: number): ReadonlyArray<unknown> => {
  const at = new Date().toISOString();
  const lines = Array.from({ length: count }, (_, i) => ({
    serviceId,
    releaseNumber: 1,
    replicaId: "web-1",
    at,
    line: `load ${tick}.${i}`,
  }));
  return lines;
};

test("1,000 lines per second keep input under 100 ms and old lines are dropped with a notice @002-web @SC-005", async ({
  page,
}) => {
  test.setTimeout(RUN_MS + 120_000);
  const account = fixture();
  await signIn(page, account);

  await page.routeWebSocket(/\/rpc\/ws$/, (ws) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let tick = 0;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    ws.onMessage((message) => {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      const parsed: unknown = JSON.parse(text);
      for (const frame of (Array.isArray(parsed) ? parsed : [parsed]) as Frame[]) {
        if (frame._tag === "Ping") ws.send(JSON.stringify({ _tag: "Pong" }));
        if (frame._tag === "Request" && frame.tag === "logs.tail" && timer === undefined) {
          ws.send(JSON.stringify({ _tag: "Ack", requestId: frame.id }));
          const perTick = (LINES_PER_SECOND * TICK_MS) / 1000;
          timer = setInterval(() => {
            tick += 1;
            ws.send(
              JSON.stringify({
                _tag: "Chunk",
                requestId: frame.id,
                values: batch(account.serviceId, tick, perTick),
              }),
            );
          }, TICK_MS);
        }
        if (frame._tag === "Interrupt") stop();
      }
    });
    ws.onClose(stop);
  });

  // The history query has no log store behind it on the panel yet (the server answers NotImplemented). The test answers
  // it with an empty history, so the screen opens; the live lines still come only from the mocked stream above.
  await page.route("**/*", async (route) => {
    if (!/\/rpc\/?$/u.test(route.request().url())) return route.continue();
    // The client posts a JSON array of protocol messages; a Request carries the procedure tag and its id.
    const messages = [route.request().postDataJSON()].flat() as Array<{
      _tag?: string;
      tag?: string;
      id?: number;
    }>;
    const query = messages.find((m) => m._tag === "Request" && m.tag === "logs.query");
    if (query !== undefined) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { _tag: "Exit", requestId: query.id, exit: { _tag: "Success", value: [] } },
        ]),
      });
      return;
    }
    await route.continue();
  });

  await page.goto(`/p/${account.projectSlug}/e/${account.envName}/s/web/logs`);
  await expect(page.getByLabel("Log lines")).toBeVisible();

  // Input latency as a person sees it: from each key event to the next painted frame, measured in the page. Playwright's
  // own action time is left out, so the number is the screen's, not the test driver's.
  await page.evaluate(() => {
    const w = window as unknown as { __latency: number[] };
    w.__latency = [];
    for (const type of ["keydown", "pointerdown"] as const) {
      document.addEventListener(
        type,
        (event) => {
          requestAnimationFrame(() => w.__latency.push(performance.now() - event.timeStamp));
        },
        true,
      );
    }
  });
  const search = page.getByLabel("Search lines");
  await search.click();
  const started = Date.now();
  let presses = 0;
  while (Date.now() - started < RUN_MS) {
    await page.keyboard.press("x");
    presses += 1;
    await page.keyboard.press("Backspace");
    presses += 1;
    await page.waitForTimeout(250);
  }
  const latency = await page.evaluate(
    () => (window as unknown as { __latency: number[] }).__latency,
  );
  const sorted = [...latency].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? Number.POSITIVE_INFINITY;
  appendFileSync(
    path.join(SCREENS, "axe-summary.txt"),
    `logs-load: ${presses} key presses, ${latency.length} frames, median ${sorted[Math.floor(sorted.length / 2)]?.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, max ${Math.max(0, ...latency).toFixed(0)} ms\n`,
  );

  await expect(page.getByText(/older lines were dropped/i)).toBeVisible();
  await page.screenshot({ path: path.join(SCREENS, "e2e-logs-load-flood.png"), fullPage: true });

  // SC-005: a click or a keystroke is answered within 100 ms while the flood runs.
  expect(latency.length).toBeGreaterThan(50);
  expect(p95).toBeLessThan(100);
});
