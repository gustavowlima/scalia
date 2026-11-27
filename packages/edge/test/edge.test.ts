import { expect, test } from "bun:test";
import { buildIpRoutes, parseCidr, resolveIpPolicy } from "@/index";

test("accepts IPv4, IPv6 and CIDR ranges, rejects garbage", () => {
  expect(parseCidr("203.0.113.7")).toEqual({ ok: true, value: "203.0.113.7" });
  expect(parseCidr("203.0.113.0/24")).toEqual({ ok: true, value: "203.0.113.0/24" });
  expect(parseCidr("2001:db8::/32")).toEqual({ ok: true, value: "2001:db8::/32" });
  expect(parseCidr("203.0.113.0/33").ok).toBe(false);
  expect(parseCidr("300.1.1.1").ok).toBe(false);
  expect(parseCidr("10.0.0.0/8/8").ok).toBe(false);
});

test("deny from a higher scope is kept at every lower level", () => {
  const policy = resolveIpPolicy([
    { scope: "platform", deny: ["198.51.100.0/24"] },
    { scope: "service", deny: ["203.0.113.9"], allow: [] },
  ]);
  expect(policy.deny).toEqual(["198.51.100.0/24", "203.0.113.9"]);
  expect(policy.allowSets).toEqual([]);
});

test("every allow list must match, so a service can only narrow access", () => {
  const policy = resolveIpPolicy([
    { scope: "organization", deny: [], allow: ["10.0.0.0/8", "192.0.2.0/24"] },
    { scope: "service", deny: [], allow: ["10.1.0.0/16"] },
  ]);
  expect(policy.allowSets).toHaveLength(2);
});

test("builds abort routes for deny and for allow-only", () => {
  const routes = buildIpRoutes(
    resolveIpPolicy([{ scope: "project", deny: ["203.0.113.9"], allow: ["10.0.0.0/8"] }]),
  );
  expect(routes).toEqual([
    {
      match: [{ remote_ip: { ranges: ["203.0.113.9"] } }],
      handle: [{ handler: "static_response", abort: true }],
      terminal: true,
    },
    {
      match: [{ not: [{ remote_ip: { ranges: ["10.0.0.0/8"] } }] }],
      handle: [{ handler: "static_response", abort: true }],
      terminal: true,
    },
  ]);
});

test("uses client_ip when the proxy sits behind Cloudflare", () => {
  const routes = buildIpRoutes(
    resolveIpPolicy([{ scope: "service", deny: ["203.0.113.9"] }]),
    "client_ip",
  );
  expect(routes[0]?.match).toEqual([{ client_ip: { ranges: ["203.0.113.9"] } }]);
});
