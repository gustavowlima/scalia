import { isIP } from "node:net";
import { ValidationError } from "@scalia/contracts";
import type { IpRules } from "@scalia/edge";
import { buildIpRoutes, resolveIpPolicy } from "@scalia/edge";
import type { ChallengeEntry } from "@/domains/acme";
import { validateCustomHost } from "@/domains/custom";

// Full Caddy config for one edge (ADR-010, ADR-025, ADR-033). The panel builds it; the agent POSTs it to the Admin API
// over the local socket. Pure: no I/O, no secrets. Private keys are referenced by file path (load_files) and never
// written into this JSON.

// Replica addresses are WireGuard-routed inside 10.96.0.0/12 (ADR-023): the edge dials them over the tunnel.
const REPLICA_BLOCK_FIRST = 96;
const REPLICA_BLOCK_LAST = 111;

// Timing values live here and nowhere else. Active checks poll the service's health path; passive checks take a
// replica out of rotation after `threshold` failures inside FAIL_WINDOW.
export const EDGE_TIMING = {
  lbRetries: 2,
  lbTryDuration: "5s",
  lbTryInterval: "250ms",
  failWindow: "30s",
  // Upstreams are on the WireGuard mesh, where a dial takes milliseconds: a dead replica costs 1 s, not Caddy's 3 s default,
  // before the retry goes to another one (T042).
  dialTimeout: "1s",
  unhealthyStatus: [500, 502, 503, 504],
} as const;

export type ReplicaUpstream = { readonly ip: string; readonly port: number };

export type HealthSpec = {
  readonly path: string;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
  readonly threshold: number;
};

export type EdgeRoute = {
  // An exact host, or a platform wildcard such as *.apps.example.com (one label deep, as the certificate covers).
  readonly host: string;
  readonly upstreams: ReadonlyArray<ReplicaUpstream>;
  readonly health: HealthSpec;
  // The IP rules of each scope that applies to this service (ADR-033); resolved by @scalia/edge.
  readonly ipRules: ReadonlyArray<IpRules>;
};

export type CertificateFiles = { readonly certificateFile: string; readonly keyFile: string };

export type EdgeConfigInput = {
  readonly edgeId: string;
  readonly adminListen: string;
  readonly routes: ReadonlyArray<EdgeRoute>;
  // HTTP-01 challenge entries from acme.ts; only the entries for this edge are published here.
  readonly challenges: ReadonlyArray<ChallengeEntry>;
  readonly certificates: ReadonlyArray<CertificateFiles>;
};

export type CaddyConfig = {
  readonly admin: { readonly listen: string };
  readonly apps: {
    readonly http: { readonly servers: Readonly<Record<string, unknown>> };
    readonly tls?: {
      readonly certificates: {
        readonly load_files: ReadonlyArray<{ readonly certificate: string; readonly key: string }>;
      };
    };
  };
};

const invalid = (field: string, cause: string, fix: string): never => {
  throw new ValidationError({ field, cause, fix });
};

const checkPort = (port: number, field: string): void => {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    invalid(field, `port ${port} is outside 1..65535`, "Use the port the replica listens on");
};

const checkReplicaIp = (ip: string): void => {
  const [first, second] = ip.split(".").map(Number);
  const inBlock =
    isIP(ip) === 4 &&
    first === 10 &&
    second !== undefined &&
    second >= REPLICA_BLOCK_FIRST &&
    second <= REPLICA_BLOCK_LAST;
  if (!inBlock)
    invalid(
      "upstreams",
      `upstream ${ip} is not a replica address in 10.96.0.0/12`,
      "Dial the replica's WireGuard address from the IPAM plan (ADR-023)",
    );
};

const checkHost = (host: string): string => {
  const exact = host.startsWith("*.") ? host.slice(2) : host;
  const checked = validateCustomHost(exact);
  if (!checked.ok)
    throw new ValidationError({ field: "host", cause: checked.cause, fix: checked.fix });
  return host.startsWith("*.") ? `*.${checked.value}` : checked.value;
};

// Caddy durations are strings; the inputs are whole seconds, so the rendering cannot be malformed.
const seconds = (n: number): string => `${n}s`;

// An absolute path of unreserved and query characters, so it cannot break out of the request line.
const HEALTH_PATH = /^\/[A-Za-z0-9._~/%?=&-]*$/;

const replicaRoute = (route: EdgeRoute) => ({
  handler: "reverse_proxy",
  upstreams: route.upstreams.map((upstream) => ({ dial: `${upstream.ip}:${upstream.port}` })),
  load_balancing: {
    retries: EDGE_TIMING.lbRetries,
    try_duration: EDGE_TIMING.lbTryDuration,
    try_interval: EDGE_TIMING.lbTryInterval,
    selection_policy: { policy: "round_robin" },
  },
  transport: { protocol: "http", dial_timeout: EDGE_TIMING.dialTimeout },
  health_checks: {
    active: {
      uri: route.health.path,
      interval: seconds(route.health.intervalSeconds),
      timeout: seconds(route.health.timeoutSeconds),
    },
    passive: {
      fail_duration: EDGE_TIMING.failWindow,
      max_fails: route.health.threshold,
      unhealthy_status: [...EDGE_TIMING.unhealthyStatus],
    },
  },
});

const validateRoute = (route: EdgeRoute): void => {
  checkHost(route.host);
  if (route.upstreams.length === 0)
    invalid(
      "upstreams",
      `host ${route.host} has no replica`,
      "Deploy at least one replica before routing the host",
    );
  for (const upstream of route.upstreams) {
    checkReplicaIp(upstream.ip);
    checkPort(upstream.port, "upstreams");
  }
  if (!HEALTH_PATH.test(route.health.path))
    invalid(
      "health.path",
      `health path "${route.health.path}" is not an absolute path`,
      "Use a path like /healthz",
    );
  if (route.health.threshold < 1)
    invalid(
      "health.threshold",
      "health threshold must be at least 1",
      "Use a threshold of 1 or more",
    );
};

const hostRoute = (route: EdgeRoute) => {
  const ipRoutes = buildIpRoutes(resolveIpPolicy(route.ipRules));
  return {
    match: [{ host: [checkHost(route.host)] }],
    handle: [{ handler: "subroute", routes: [...ipRoutes, { handle: [replicaRoute(route)] }] }],
    terminal: true,
  };
};

// The HTTP-01 response: the key authorization for the token, served as text, as RFC 8555 section 8.3 requires.
const challengeRoute = (entry: ChallengeEntry) => ({
  match: [{ host: [entry.host], path: [entry.path] }],
  handle: [
    {
      handler: "static_response",
      status_code: 200,
      headers: { "Content-Type": ["text/plain"] },
      body: entry.keyAuthorization,
    },
  ],
  terminal: true,
});

// Everything else on port 80 goes to HTTPS. Automatic HTTPS is off, so the redirect is ours.
const redirectRoute = {
  handle: [
    {
      handler: "static_response",
      status_code: 308,
      headers: { Location: ["https://{http.request.host}{http.request.uri}"] },
    },
  ],
  terminal: true,
};

export const buildCaddyConfig = (input: EdgeConfigInput): CaddyConfig => {
  for (const route of input.routes) validateRoute(route);
  const hosts = input.routes.map((route) => route.host);
  if (new Set(hosts).size !== hosts.length)
    invalid("routes", "the same host appears in two routes", "Give each host one route");

  const challenges = input.challenges.filter((entry) => entry.edgeId === input.edgeId);
  const automaticHttps = { disable: true };
  const certificates = input.certificates;
  return {
    admin: { listen: input.adminListen },
    apps: {
      http: {
        servers: {
          http: {
            listen: [":80"],
            automatic_https: automaticHttps,
            routes: [...challenges.map(challengeRoute), redirectRoute],
          },
          https: {
            listen: [":443"],
            automatic_https: automaticHttps,
            // Explicit: with automatic HTTPS off, a server without a TLS policy serves plain HTTP on :443. An empty policy
            // is the default one, which serves the certificates loaded below (load_files) for every name.
            tls_connection_policies: [{}],
            routes: input.routes.map(hostRoute),
          },
        },
      },
      ...(certificates.length > 0
        ? {
            tls: {
              certificates: {
                // Caddy's load_files field names: certificate and key are file paths written by the agent.
                load_files: certificates.map((file) => ({
                  certificate: file.certificateFile,
                  key: file.keyFile,
                })),
              },
            },
          }
        : {}),
    },
  };
};
