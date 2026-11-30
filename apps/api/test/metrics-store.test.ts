import { afterAll, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  MetricsStore,
  pointsOf,
  renderSamples,
  seriesQuery,
  serviceSelector,
  stepFor,
  unconfiguredMetricsStore,
  victoriaMetricsStore,
  vmSelector,
} from "@/observability/metrics-store";

const REL = "0b4c2c1e-5f1a-4c3e-9d2b-7a6e5f4d3c2b";
const sample = {
  replicaId: `${REL}-0`,
  at: 1_700_000_000_000,
  cpuSeconds: 2.5,
  memoryBytes: 1024,
  ioReadBytes: 10,
  ioWriteBytes: 20,
  restarts: 1,
};

// T079: the import body names the VM and the replica on every series, with the agent's timestamp in milliseconds.
test("samples render as one Prometheus text line per series, labelled with the VM and the replica", () => {
  const lines = renderSamples("vm-1", [sample]).split("\n");
  expect(lines).toContain(
    `scalia_replica_cpu_seconds_total{vm="vm-1",replica="${REL}-0"} 2.5 1700000000000`,
  );
  expect(lines).toContain(
    `scalia_replica_memory_bytes{vm="vm-1",replica="${REL}-0"} 1024 1700000000000`,
  );
  expect(lines.length).toBe(5);
});

test("a series query reads only the selected replicas, and an unknown series is refused", () => {
  const selector = serviceSelector([REL]);
  expect(selector).toBe(`replica=~"(${REL})-[0-9]+"`);
  const cpu = seriesQuery("cpu", selector, 60, true);
  expect(cpu).toEqual({
    ok: true,
    value: `sum by (replica) (rate(scalia_replica_cpu_seconds_total{${selector}}[60s]))`,
  });
  expect(seriesQuery("memory", vmSelector("vm-1"), 15, false)).toEqual({
    ok: true,
    value: 'sum(scalia_replica_memory_bytes{vm="vm-1"})',
  });
  const unknown = seriesQuery('cpu"}) or vector(1', selector, 60, true);
  expect(unknown.ok).toBe(false);
});

test("the step aims at about 100 points and never goes below the 15-second round", () => {
  expect(stepFor(new Date(0), new Date(3_600_000))).toBe(36);
  expect(stepFor(new Date(0), new Date(60_000))).toBe(15);
});

test("a query_range matrix becomes chart points with the replica, oldest first", () => {
  const points = pointsOf({
    status: "success",
    data: {
      resultType: "matrix",
      result: [
        {
          metric: { replica: `${REL}-0` },
          values: [
            [1_700_000_060, "0.5"],
            [1_700_000_000, "0.25"],
          ],
        },
        { metric: {}, values: [[1_700_000_030, "NaN"]] },
      ],
    },
  });
  expect(points).toEqual([
    { at: new Date(1_700_000_000_000).toISOString(), value: 0.25, replica: `${REL}-0` },
    { at: new Date(1_700_000_060_000).toISOString(), value: 0.5, replica: `${REL}-0` },
  ]);
});

// A fake VictoriaMetrics: it records the import bodies and answers every query_range with one point.
const imports: string[] = [];
const queries: URLSearchParams[] = [];
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/import/prometheus" && request.method === "POST") {
      imports.push(await request.text());
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/v1/query_range") {
      queries.push(url.searchParams);
      return Response.json({
        status: "success",
        data: {
          resultType: "matrix",
          result: [{ metric: { replica: `${REL}-0` }, values: [[1_700_000_000, "0.5"]] }],
        },
      });
    }
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => fake.stop(true));

const store = Effect.runSync(
  MetricsStore.pipe(Effect.provide(victoriaMetricsStore(`http://127.0.0.1:${fake.port}/`))),
);

test("the VictoriaMetrics store imports the samples and reads a range back", async () => {
  await Effect.runPromise(store.write("vm-1", [sample]));
  expect(imports[0]).toContain(`replica="${REL}-0"`);
  const points = await Effect.runPromise(
    store.range({ promql: "up", from: new Date(0), to: new Date(60_000), stepSeconds: 15 }),
  );
  expect(points).toEqual([
    { at: new Date(1_700_000_000_000).toISOString(), value: 0.5, replica: `${REL}-0` },
  ]);
  expect(queries[0]?.get("query")).toBe("up");
  expect(queries[0]?.get("step")).toBe("15s");
});

test("a store that does not answer, or no store at all, is refused with a cause and a fix", async () => {
  const down = Effect.runSync(
    MetricsStore.pipe(Effect.provide(victoriaMetricsStore("http://127.0.0.1:1"))),
  );
  const failed = await Effect.runPromise(
    down
      .range({ promql: "up", from: new Date(0), to: new Date(60_000), stepSeconds: 15 })
      .pipe(Effect.flip),
  );
  expect(failed.fix).toContain("SCALIA_METRICS_URL");
  const none = await Effect.runPromise(
    unconfiguredMetricsStore
      .range({ promql: "up", from: new Date(0), to: new Date(60_000), stepSeconds: 15 })
      .pipe(Effect.flip),
  );
  expect(none.cause).toContain("no metrics store");
});

// spec metrics-two-nodes: with two control nodes the panel writes to both and reads from the first that answers, and the
// credentials in a URL go as an Authorization header (FR-001, FR-002).
test("with several nodes a write reaches each one, with its credentials, and a read falls back past a node that is down", async () => {
  const seen: Array<string | null> = [];
  const guarded = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push(request.headers.get("authorization"));
      if (request.headers.get("authorization") !== `Basic ${btoa("panel:s3cret")}`)
        return new Response("unauthorized", { status: 401 });
      if (url.pathname === "/api/v1/import/prometheus") return new Response(null, { status: 204 });
      return Response.json({ status: "success", data: { resultType: "matrix", result: [] } });
    },
  });
  try {
    const both = Effect.runSync(
      MetricsStore.pipe(
        Effect.provide(
          victoriaMetricsStore(
            `http://panel:s3cret@127.0.0.1:${guarded.port},http://127.0.0.1:${fake.port}`,
          ),
        ),
      ),
    );
    const before = imports.length;
    await Effect.runPromise(both.write("vm-2", [sample]));
    expect(imports.length).toBe(before + 1);
    expect(seen).toContain(`Basic ${btoa("panel:s3cret")}`);
    // The first node is down: the read comes from the second, and the write still succeeds there.
    const fallback = Effect.runSync(
      MetricsStore.pipe(
        Effect.provide(victoriaMetricsStore(`http://127.0.0.1:1,http://127.0.0.1:${fake.port}`)),
      ),
    );
    await Effect.runPromise(fallback.write("vm-2", [sample]));
    const points = await Effect.runPromise(
      fallback.range({ promql: "up", from: new Date(0), to: new Date(60_000), stepSeconds: 15 }),
    );
    expect(points.length).toBe(1);
    // No node answers: refused.
    const none = Effect.runSync(
      MetricsStore.pipe(
        Effect.provide(victoriaMetricsStore("http://127.0.0.1:1,http://127.0.0.1:2")),
      ),
    );
    expect((await Effect.runPromise(none.write("vm-2", [sample]).pipe(Effect.flip))).fix).toContain(
      "SCALIA_METRICS_URL",
    );
  } finally {
    guarded.stop(true);
  }
});

// specs/web-closing FR-008: the screen shows "cause fix"; both are full sentences, so they read as two.
test("the refusals of the metrics store are full sentences in cause and fix @web-closing @FR-008", async () => {
  const none = await Effect.runPromise(
    unconfiguredMetricsStore
      .range({ promql: "up", from: new Date(0), to: new Date(60_000), stepSeconds: 15 })
      .pipe(Effect.flip),
  );
  const series = seriesQuery("requests", 'vm="x"', 15, false);
  const sentences = [none.cause, none.fix, ...(series.ok ? [] : [series.cause, series.fix])];
  expect(sentences).toHaveLength(4);
  for (const text of sentences) expect(text).toMatch(/^[A-Z].*\.$/);
});
