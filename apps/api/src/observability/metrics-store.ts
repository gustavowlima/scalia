// The metrics store (ADR-034, T079): replica counters pushed by the agents (agent.metrics) are written to VictoriaMetrics, which
// keeps them 30 days (-retentionPeriod=30d), and metrics.query reads them back. The agents never reach VictoriaMetrics: the
// panel writes on their behalf after checking that each replica is on the VM that sent it (agent/rpc.ts), so a VM cannot write
// another VM's series and the store needs no credential on the mesh.
//
// The query side builds PromQL from a fixed series list and from ids the panel resolved itself (the service's releases or a VM
// id): no text of the request reaches the query.
import type { AgentMetricSample, MetricPoint as MetricPointSchema } from "@scalia/contracts";
import { Context, Data, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { Result } from "@/network/ipam";

type MetricPoint = typeof MetricPointSchema.Type;

export class MetricsUnavailable extends Data.TaggedError("MetricsUnavailable")<{
  readonly cause: string;
  readonly fix: string;
}> {}

export type MetricsStoreShape = {
  readonly write: (
    vmId: string,
    samples: ReadonlyArray<AgentMetricSample>,
  ) => Effect.Effect<void, MetricsUnavailable>;
  readonly range: (
    query: RangeQuery,
  ) => Effect.Effect<ReadonlyArray<MetricPoint>, MetricsUnavailable>;
};

export class MetricsStore extends Context.Service<MetricsStore, MetricsStoreShape>()(
  "api/observability/MetricsStore",
) {}

export type RangeQuery = {
  readonly promql: string;
  readonly from: Date;
  readonly to: Date;
  readonly stepSeconds: number;
};

// The series a chart may ask for, and the metric each one reads. Rates are per second over the step.
export const METRIC_SERIES = ["cpu", "memory", "restarts", "io_read", "io_write"] as const;
export type MetricSeries = (typeof METRIC_SERIES)[number];

const METRIC = {
  cpu: "scalia_replica_cpu_seconds_total",
  memory: "scalia_replica_memory_bytes",
  restarts: "scalia_replica_restarts_total",
  io_read: "scalia_replica_io_read_bytes_total",
  io_write: "scalia_replica_io_write_bytes_total",
} as const;

const SAMPLE_FIELD = {
  cpu: "cpuSeconds",
  memory: "memoryBytes",
  restarts: "restarts",
  io_read: "ioReadBytes",
  io_write: "ioWriteBytes",
} as const satisfies Record<MetricSeries, keyof AgentMetricSample>;

// Label values are ids the panel validated (Id in the contracts); quotes and backslashes are escaped anyway.
const labelValue = (value: string): string => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const regexLiteral = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\\\$&");

// Pure: the import body, one line per series per sample, in Prometheus text format with a millisecond timestamp.
export const renderSamples = (vmId: string, samples: ReadonlyArray<AgentMetricSample>): string =>
  samples
    .flatMap((sample) =>
      METRIC_SERIES.map(
        (series) =>
          `${METRIC[series]}{vm="${labelValue(vmId)}",replica="${labelValue(sample.replicaId)}"} ${sample[SAMPLE_FIELD[series]]} ${sample.at}`,
      ),
    )
    .join("\n");

// Pure: the selector of a service's replicas (ids are `<releaseId>-<index>`), or of a VM's.
export const serviceSelector = (releaseIds: ReadonlyArray<string>): string =>
  `replica=~"(${releaseIds.map(regexLiteral).join("|")})-[0-9]+"`;
export const vmSelector = (vmId: string): string => `vm="${labelValue(vmId)}"`;

// Pure: the step of a window, about 100 points and never below the agents' 15-second round.
export const stepFor = (from: Date, to: Date): number =>
  Math.max(15, Math.ceil((to.getTime() - from.getTime()) / 1000 / 100));

// Pure: the PromQL of a series. `byReplica` keeps one line per replica (a service chart); without it the VM's replicas are summed.
export const seriesQuery = (
  series: string,
  selector: string,
  stepSeconds: number,
  byReplica: boolean,
): Result<string> => {
  if (!(METRIC_SERIES as ReadonlyArray<string>).includes(series))
    return {
      ok: false,
      cause: `Series "${series}" is not one of ${METRIC_SERIES.join(", ")}.`,
      fix: `Ask for one of ${METRIC_SERIES.join(", ")}.`,
    };
  const known = series as MetricSeries;
  const window = `[${Math.max(stepSeconds, 60)}s]`;
  const inner =
    known === "memory"
      ? `${METRIC[known]}{${selector}}`
      : known === "restarts"
        ? `increase(${METRIC[known]}{${selector}}${window})`
        : `rate(${METRIC[known]}{${selector}}${window})`;
  return { ok: true, value: byReplica ? `sum by (replica) (${inner})` : `sum(${inner})` };
};

const Matrix = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    resultType: Schema.Literal("matrix"),
    result: Schema.Array(
      Schema.Struct({
        metric: Schema.Record(Schema.String, Schema.String),
        values: Schema.Array(Schema.Tuple([Schema.Number, Schema.String])),
      }),
    ),
  }),
});
const decodeMatrix = Schema.decodeUnknownEffect(Matrix);

// Pure: the matrix of a query_range answer as chart points, oldest first; values that are not numbers are left out.
export const pointsOf = (matrix: typeof Matrix.Type): ReadonlyArray<MetricPoint> =>
  matrix.data.result
    .flatMap((line) =>
      line.values.flatMap(([seconds, value]): ReadonlyArray<MetricPoint> => {
        const number = Number(value);
        if (!Number.isFinite(number)) return [];
        const at = new Date(seconds * 1000).toISOString();
        const replica = line.metric.replica;
        return [replica === undefined ? { at, value: number } : { at, value: number, replica }];
      }),
    )
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

const unavailable = (what: string, detail: string) =>
  new MetricsUnavailable({
    cause: `The metrics store did not answer the ${what}: ${detail}.`,
    fix: "Check that VictoriaMetrics runs at SCALIA_METRICS_URL and accepts the panel's requests.",
  });

// One VictoriaMetrics node of SCALIA_METRICS_URL: its base URL without credentials, and the Authorization header they make
// (spec metrics-two-nodes): fetch refuses a URL that carries credentials, and the header keeps them out of any logged URL.
type Node = { readonly base: string; readonly authorization: string | undefined };
export const metricsNodes = (urls: string): ReadonlyArray<Node> =>
  urls
    .split(",")
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .map((text) => {
      const url = new URL(text);
      const authorization =
        url.username === ""
          ? undefined
          : `Basic ${btoa(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`)}`;
      url.username = "";
      url.password = "";
      return { base: url.toString().replace(/\/+$/, ""), authorization };
    });

// The store over VictoriaMetrics at SCALIA_METRICS_URL: one URL, or a comma-separated list of the control nodes' (spec
// metrics-two-nodes). A write goes to every node and succeeds when one accepts it; a read comes from the first that answers.
export const victoriaMetricsStore = (urls: string): Layer.Layer<MetricsStore> =>
  Layer.effect(
    MetricsStore,
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      const nodes = metricsNodes(urls);
      const signed = (node: Node, request: HttpClientRequest.HttpClientRequest) =>
        node.authorization === undefined
          ? request
          : HttpClientRequest.setHeader(request, "authorization", node.authorization);
      const writeTo = (node: Node, body: string) =>
        client
          .execute(
            signed(
              node,
              HttpClientRequest.post(`${node.base}/api/v1/import/prometheus`).pipe(
                HttpClientRequest.bodyText(body, "text/plain"),
              ),
            ),
          )
          .pipe(
            Effect.asVoid,
            Effect.mapError((error) => unavailable("import", `${node.base}: ${String(error)}`)),
          );
      const readFrom = (node: Node, query: RangeQuery) =>
        client
          .execute(
            signed(
              node,
              HttpClientRequest.get(`${node.base}/api/v1/query_range`).pipe(
                HttpClientRequest.setUrlParams({
                  query: query.promql,
                  start: String(query.from.getTime() / 1000),
                  end: String(query.to.getTime() / 1000),
                  step: `${query.stepSeconds}s`,
                }),
              ),
            ),
          )
          .pipe(
            Effect.flatMap((response) => response.json),
            Effect.flatMap(decodeMatrix),
            Effect.map(pointsOf),
            Effect.mapError((error) => unavailable("query", `${node.base}: ${String(error)}`)),
          );
      const noNode = unavailable("import", "SCALIA_METRICS_URL names no node");
      return MetricsStore.of({
        write: (vmId, samples) => {
          if (samples.length === 0) return Effect.void;
          const body = renderSamples(vmId, samples);
          return Effect.forEach(nodes, (node) => Effect.result(writeTo(node, body)), {
            concurrency: "unbounded",
          }).pipe(
            Effect.flatMap((results) => {
              const failures = results.flatMap((result) =>
                result._tag === "Failure" ? [result.failure] : [],
              );
              if (failures.length < results.length) return Effect.void;
              return Effect.fail(failures[0] ?? noNode);
            }),
          );
        },
        range: (query) =>
          nodes.reduce<Effect.Effect<ReadonlyArray<MetricPoint>, MetricsUnavailable>>(
            (previous, node) => previous.pipe(Effect.catch(() => readFrom(node, query))),
            Effect.fail(noNode),
          ),
      });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));

// No store configured: pushed samples are dropped, and a query is refused with the fix.
export const unconfiguredMetricsStore: MetricsStoreShape = {
  write: () => Effect.void,
  range: () =>
    Effect.fail(
      new MetricsUnavailable({
        cause: "Charts need a metrics store, and no metrics store is connected to the panel.",
        fix: "Run VictoriaMetrics with -retentionPeriod=30d, set SCALIA_METRICS_URL to its address and restart the panel.",
      }),
    ),
};
