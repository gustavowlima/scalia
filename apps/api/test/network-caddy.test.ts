import { expect, test } from "bun:test";
import { EDGE_CERT_DIR, ValidationError } from "@scalia/contracts";
import type { ChallengeEntry } from "@/domains/acme";
import type { EdgeRoute } from "@/network/caddy";
import { buildCaddyConfig, EDGE_TIMING } from "@/network/caddy";

const route = (overrides: Partial<EdgeRoute> = {}): EdgeRoute => ({
  host: "app.example.com",
  upstreams: [
    { ip: "10.96.0.34", port: 8080 },
    { ip: "10.96.4.66", port: 8080 },
  ],
  health: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  ipRules: [{ scope: "project", deny: ["203.0.113.9"], allow: ["198.51.100.0/24"] }],
  ...overrides,
});

const challenge = (edgeId: string, token: string): ChallengeEntry => ({
  kind: "acme-http-01",
  edgeId,
  host: "custom.example.org",
  path: `/.well-known/acme-challenge/${token}`,
  token,
  keyAuthorization: `${token}.thumb`,
});

const base = { edgeId: "edge-a", adminListen: "unix//run/scalia/caddy-admin.sock" };
const servers = (config: ReturnType<typeof buildCaddyConfig>) =>
  config.apps.http.servers as Record<
    string,
    {
      listen: string[];
      automatic_https: unknown;
      tls_connection_policies?: unknown[];
      routes: unknown[];
    }
  >;

const pair = [
  {
    certificateFile: `${EDGE_CERT_DIR}/a.crt`,
    keyFile: `${EDGE_CERT_DIR}/a.key`,
  },
];

test("upstreams are the replicas' WireGuard addresses with active and passive health checks", () => {
  const config = buildCaddyConfig({ ...base, routes: [route()], challenges: [], certificates: [] });
  const https = servers(config).https;
  expect(https?.listen).toEqual([":443"]);
  const host = https?.routes[0] as {
    match: unknown;
    handle: Array<{ routes: Array<{ handle: unknown[] }> }>;
  };
  expect(host.match).toEqual([{ host: ["app.example.com"] }]);
  const proxy = host.handle[0]?.routes.at(-1)?.handle[0] as Record<string, unknown>;
  expect(proxy.handler).toBe("reverse_proxy");
  expect(proxy.upstreams).toEqual([{ dial: "10.96.0.34:8080" }, { dial: "10.96.4.66:8080" }]);
  expect(proxy.health_checks).toEqual({
    active: { uri: "/healthz", interval: "10s", timeout: "2s" },
    passive: {
      fail_duration: EDGE_TIMING.failWindow,
      max_fails: 3,
      unhealthy_status: [500, 502, 503, 504],
    },
  });
  expect(proxy.load_balancing).toMatchObject({
    retries: 2,
    selection_policy: { policy: "round_robin" },
  });
});

// T042 (OrbStack, 29/11/2026): with Caddy's 3 s default dial timeout, a request that picked a worker which had just gone
// down waited 3 s before the retry, and clients with a 3 s timeout failed (2 per unplanned VM loss). Upstreams sit on the
// WireGuard mesh, where a dial takes milliseconds, so a 1 s dial leaves room to retry on another replica.
test("a dial to an upstream gives up after 1 s, so the retry reaches another replica in time", () => {
  const config = buildCaddyConfig({ ...base, routes: [route()], challenges: [], certificates: [] });
  const host = servers(config).https?.routes[0] as {
    handle: Array<{ routes: Array<{ handle: unknown[] }> }>;
  };
  const proxy = host.handle[0]?.routes.at(-1)?.handle[0] as Record<string, unknown>;
  expect(proxy.transport).toEqual({ protocol: "http", dial_timeout: "1s" });
});

test("IP rules from the policy become abort routes ahead of the proxy", () => {
  const config = buildCaddyConfig({ ...base, routes: [route()], challenges: [], certificates: [] });
  const host = servers(config).https?.routes[0] as { handle: Array<{ routes: unknown[] }> };
  const inner = host.handle[0]?.routes ?? [];
  expect(inner.length).toBeGreaterThan(1);
  expect(JSON.stringify(inner[0])).toContain("203.0.113.9");
  expect(JSON.stringify(inner[0])).toContain("abort");
  expect(JSON.stringify(inner)).toContain("198.51.100.0/24");
});

test("automatic HTTPS is off, port 80 serves only this edge's challenges and then redirects", () => {
  const challenges = [challenge("edge-a", "A".repeat(43)), challenge("edge-b", "B".repeat(43))];
  const config = buildCaddyConfig({ ...base, routes: [route()], challenges, certificates: [] });
  const http = servers(config).http;
  expect(http?.automatic_https).toEqual({ disable: true });
  expect(servers(config).https?.automatic_https).toEqual({ disable: true });
  expect(http?.routes).toHaveLength(2);
  const served = http?.routes[0] as {
    match: unknown;
    handle: Array<{ body: string; status_code: number }>;
  };
  expect(served.match).toEqual([
    { host: ["custom.example.org"], path: [`/.well-known/acme-challenge/${"A".repeat(43)}`] },
  ]);
  expect(served.handle[0]).toMatchObject({ status_code: 200, body: `${"A".repeat(43)}.thumb` });
  expect(JSON.stringify(http?.routes[1])).toContain(
    "https://{http.request.host}{http.request.uri}",
  );
  expect(JSON.stringify(config)).not.toContain("B".repeat(43));
});

// With automatic HTTPS off, a server with no TLS policy serves plain HTTP on :443 (checked on Caddy 2.11.9: no certificate
// is served without the policy, and the installed pair is served with it). The policy is explicit in every config.
test("the https server has an explicit default TLS policy, with or without a loaded certificate pair", () => {
  const without = buildCaddyConfig({
    ...base,
    routes: [route()],
    challenges: [],
    certificates: [],
  });
  expect(servers(without).https?.tls_connection_policies).toEqual([{}]);
  const withPair = buildCaddyConfig({
    ...base,
    routes: [route()],
    challenges: [],
    certificates: pair,
  });
  expect(servers(withPair).https?.tls_connection_policies).toEqual([{}]);
  expect(withPair.apps.tls).toEqual({
    certificates: {
      load_files: [
        {
          certificate: `${EDGE_CERT_DIR}/a.crt`,
          key: `${EDGE_CERT_DIR}/a.key`,
        },
      ],
    },
  });
  // The port 80 server does no TLS, so it has no policy.
  expect(servers(withPair).http?.tls_connection_policies).toBeUndefined();
});

test("certificates are referenced by file path, and tls is omitted when there are none", () => {
  const withCerts = buildCaddyConfig({
    ...base,
    routes: [route()],
    challenges: [],
    certificates: [
      { certificateFile: "/run/scalia/tls/wild.pem", keyFile: "/run/scalia/tls/wild.key" },
    ],
  });
  expect(withCerts.apps.tls).toEqual({
    certificates: {
      load_files: [{ certificate: "/run/scalia/tls/wild.pem", key: "/run/scalia/tls/wild.key" }],
    },
  });
  const without = buildCaddyConfig({
    ...base,
    routes: [route()],
    challenges: [],
    certificates: [],
  });
  expect("tls" in without.apps).toBe(false);
});

test("wildcard hosts are accepted; upstreams outside the replica block are refused", () => {
  expect(() =>
    buildCaddyConfig({
      ...base,
      routes: [route({ host: "*.apps.example.com" })],
      challenges: [],
      certificates: [],
    }),
  ).not.toThrow();
  const refused: Array<Partial<EdgeRoute>> = [
    { upstreams: [{ ip: "10.200.0.11", port: 8080 }] },
    { upstreams: [{ ip: "10.112.0.1", port: 8080 }] },
    { upstreams: [{ ip: "10.96.0.34", port: 0 }] },
    { upstreams: [] },
    { host: "localhost" },
    { host: "*.example.com." },
    { health: { path: "healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 } },
    { health: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 0 } },
  ];
  for (const override of refused)
    expect(() =>
      buildCaddyConfig({ ...base, routes: [route(override)], challenges: [], certificates: [] }),
    ).toThrow(ValidationError);
});

test("the same host in two routes is refused", () => {
  expect(() =>
    buildCaddyConfig({ ...base, routes: [route(), route()], challenges: [], certificates: [] }),
  ).toThrow(ValidationError);
});
