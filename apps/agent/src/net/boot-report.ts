// The boot report (T073, FR-061): at each session with the panel, agent-net sends the OS digest and the host facts. The
// panel compares the digest with the one it recorded for this VM at registration, and moves the VM's state on a mismatch.
// The request goes over the same mTLS identity as the sync link, to POST /agent/boot-report. agent-exec reads the facts
// (host.probe); this module only sends them. A failure is reported by the caller and never ends the session.

import { AGENT_BOOT_REPORT_PATH, AgentBootReportResponse } from "@scalia/contracts";
import { Duration, Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { ExecLinkService } from "@/net/exec-link";
import type { LinkTls } from "@/net/identity";
import { buildBootReport } from "@/net/report";
import type { Refusal } from "@/reconcile/types";
import { message } from "@/reconcile/types";

// The agent's version, as the panel's server detail shows it. Bumped with the agent's releases (apps/agent/package.json).
export const AGENT_VERSION = "0.0.0";

// The panel answers at once; the limit only stops a hung request from holding a session's report.
export const BOOT_REPORT_TIMEOUT = Duration.minutes(2);

export type BootReportRefusal = Refusal<
  "probe" | "invalid-report" | "transport" | "invalid-response"
>;

// The HTTP client that presents the VM's certificate: the link's identity, passed to Bun's fetch (which takes the TLS
// options, as Bun's WebSocket does in identity.ts). Every other option of the fetch client is the platform's default.
const tlsHttpClient = (tlsOptions: {
  readonly cert?: string;
  readonly key?: string;
  readonly ca?: string;
}): Layer.Layer<HttpClient.HttpClient> => {
  const tlsFetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) =>
      fetch(input, { ...init, tls: tlsOptions }),
    { preconnect: fetch.preconnect },
  );
  // The Fetch service is part of the layer's OUTPUT, not only its construction: the fetch client reads it from the request's
  // fiber, and an outer client's default fetch would otherwise send the request without the certificate (the boot report did
  // that until this fix; see test/boot-report-send.test.ts, "under an outer fetch client").
  const fetchService = Layer.succeed(FetchHttpClient.Fetch, tlsFetch);
  return FetchHttpClient.layer.pipe(Layer.provideMerge(fetchService));
};

export const mtlsHttpClient = (tls: LinkTls): Layer.Layer<HttpClient.HttpClient> =>
  tlsHttpClient({ cert: tls.cert, key: tls.key, ...(tls.ca === undefined ? {} : { ca: tls.ca }) });

// The client of the registration, which has no certificate yet: it trusts the panel's CA (SCALIA_PANEL_CA_FILE) as the link
// does, or the system store when none is set (bug registration-panel-ca).
export const panelTrustHttpClient = (ca: string | undefined): Layer.Layer<HttpClient.HttpClient> =>
  ca === undefined ? FetchHttpClient.layer : tlsHttpClient({ ca });

// Probes the host and posts the boot report. The body is the contract's: the digest and the five host facts, nothing else.
export const sendBootReport = (input: {
  readonly panelUrl: string;
  readonly link: ExecLinkService;
}): Effect.Effect<AgentBootReportResponse, BootReportRefusal, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const [host, replicas] = yield* Effect.all(
      [
        input.link
          .hostProbe()
          .pipe(
            Effect.mapError(
              (error): BootReportRefusal => ({ kind: "probe", cause: error.cause, fix: error.fix }),
            ),
          ),
        // What the host runs, so the panel stops what a previous registration left (bug orphan-replicas-after-reenroll). A list
        // that cannot be read leaves the field out: the report still goes, and the panel stops nothing.
        input.link.replicas().pipe(Effect.option),
      ],
      { concurrency: "unbounded" },
    );
    const report = buildBootReport({ os: host.os, capabilities: host.hardware });
    if (!report.ok)
      return yield* Effect.fail<BootReportRefusal>({
        kind: "invalid-report",
        cause: report.cause,
        fix: report.fix,
      });
    const request = yield* HttpClientRequest.post(
      `${input.panelUrl}${AGENT_BOOT_REPORT_PATH}`,
    ).pipe(
      HttpClientRequest.bodyJson({
        os: report.value.os,
        ...report.value.capabilities,
        // T047: the versions and the boot time the server detail shows. Docker is podman on Scalia VMs.
        versions: {
          agent: AGENT_VERSION,
          edge: host.facts?.caddy ?? null,
          docker: host.facts?.podman ?? null,
        },
        bootedAt: host.facts?.bootedAt ?? null,
        ...(Option.isSome(replicas)
          ? { replicas: replicas.value.slice(0, 500).map((replica) => replica.id) }
          : {}),
      }),
      Effect.mapError(
        (error): BootReportRefusal => ({
          kind: "invalid-report",
          cause: `the boot report could not be encoded: ${message(error)}`,
          fix: "report this as an agent bug; the request shape is fixed by the contract",
        }),
      ),
    );
    const client = yield* HttpClient.HttpClient;
    return yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AgentBootReportResponse)),
      Effect.mapError(
        (error): BootReportRefusal => ({
          kind: "transport",
          cause: `the panel did not accept the boot report: ${message(error)}`,
          fix: "check the panel URL and the VM's certificate; the next session sends the report again",
        }),
      ),
      Effect.timeoutOrElse({
        duration: BOOT_REPORT_TIMEOUT,
        orElse: () =>
          Effect.fail<BootReportRefusal>({
            kind: "transport",
            cause: "the panel did not answer the boot report in time",
            fix: "check the panel and the link; the next session sends the report again",
          }),
      }),
    );
  });
