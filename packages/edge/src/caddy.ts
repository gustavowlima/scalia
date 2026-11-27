import type { ResolvedIpPolicy } from "./policy";

// Caddy native JSON route fragments (see `caddy adapt` for the Caddyfile equivalent).
// "remote_ip" uses the TCP peer; behind Cloudflare use "client_ip" with trusted proxies (ADR-033).
export type IpMatchSource = "remote_ip" | "client_ip";

export type CaddyRoute = {
  readonly match: ReadonlyArray<unknown>;
  readonly handle: ReadonlyArray<unknown>;
  readonly terminal: true;
};

const abort = { handler: "static_response", abort: true };

export const buildIpRoutes = (
  policy: ResolvedIpPolicy,
  source: IpMatchSource = "remote_ip",
): ReadonlyArray<CaddyRoute> => {
  const routes: Array<CaddyRoute> = [];
  if (policy.deny.length > 0) {
    routes.push({
      match: [{ [source]: { ranges: [...policy.deny] } }],
      handle: [abort],
      terminal: true,
    });
  }
  for (const set of policy.allowSets) {
    routes.push({
      match: [{ not: [{ [source]: { ranges: [...set] } }] }],
      handle: [abort],
      terminal: true,
    });
  }
  return routes;
};
