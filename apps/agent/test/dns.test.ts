import { expect, test } from "bun:test";
import {
  type AddressSets,
  gatewayOf,
  gatewaysOf,
  isReplicaSource,
  parseInternalName,
  resolve,
  upstreamFromResolvConf,
} from "@/net/dns";

const sets: AddressSets = {
  "acme.prod": [
    { service: "api", ip: "10.96.4.2", healthy: true },
    { service: "api", ip: "10.96.4.3", healthy: true },
    { service: "api", ip: "10.96.4.4", healthy: false },
    { service: "web", ip: "10.96.4.5", healthy: true },
  ],
  "globex.prod": [{ service: "api", ip: "10.96.4.34", healthy: true }],
};

test("a source in the same set gets the healthy replicas of the service", () => {
  const answer = resolve({ name: "api.prod.acme.internal", sourceIp: "10.96.4.5", sets });
  expect(answer).toEqual({ kind: "answer", ips: ["10.96.4.2", "10.96.4.3"] });
});

test("the same service name from another project is NXDOMAIN, never its addresses", () => {
  const answer = resolve({ name: "api.prod.acme.internal", sourceIp: "10.96.4.34", sets });
  expect(answer).toEqual({ kind: "nxdomain" });
});

test("an unknown project is NXDOMAIN, the same as a known one from outside", () => {
  const answer = resolve({ name: "api.prod.ghost.internal", sourceIp: "10.96.4.34", sets });
  expect(answer).toEqual({ kind: "nxdomain" });
});

test("a name with extra labels is refused by the parser and answered NXDOMAIN", () => {
  const parsed = parseInternalName("x.api.prod.acme.internal");
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) {
    expect(parsed.error.kind).toBe("invalid_name");
    expect(parsed.error.cause.length).toBeGreaterThan(0);
    expect(parsed.error.fix.length).toBeGreaterThan(0);
  }
  expect(resolve({ name: "x.api.prod.acme.internal", sourceIp: "10.96.4.5", sets })).toEqual({
    kind: "nxdomain",
  });
});

test("the parser returns service, environment and project", () => {
  expect(parseInternalName("API.Prod.Acme.internal.")).toEqual({
    ok: true,
    value: { service: "api", environment: "prod", project: "acme" },
  });
});

test("a name outside .internal is not answered by this resolver", () => {
  expect(resolve({ name: "api.prod.acme.example.com", sourceIp: "10.96.4.5", sets })).toEqual({
    kind: "unhandled",
  });
});

// T051: one listener per pair gateway, and external names forwarded for replicas only.
test("the gateway of a replica is host .1 of its /27, one per pair", () => {
  expect(gatewayOf("10.96.16.2")).toBe("10.96.16.1");
  expect(gatewayOf("10.96.16.45")).toBe("10.96.16.33");
  expect(gatewayOf("not an ip")).toBeUndefined();
  const pairs: AddressSets = {
    "web.prod": [
      { service: "api", ip: "10.96.16.2", healthy: true },
      { service: "db", ip: "10.96.16.3", healthy: true },
    ],
    "shop.prod": [{ service: "api", ip: "10.96.16.34", healthy: true }],
  };
  expect(gatewaysOf(pairs)).toEqual(["10.96.16.1", "10.96.16.33"]);
  expect(isReplicaSource(pairs, "10.96.16.3")).toBe(true);
  // Anyone else who reaches a gateway is not forwarded: the agent is no open resolver.
  expect(isReplicaSource(pairs, "203.0.113.9")).toBe(false);
});

test("the upstream is the first IPv4 nameserver of resolv.conf", () => {
  const upstream = upstreamFromResolvConf(
    "# comment\nsearch lan\nnameserver ::1\nnameserver 127.0.0.53\nnameserver 1.1.1.1\n",
  );
  expect(upstream?._tag).toBe("InetAddressV4");
  expect(upstream?._tag === "InetAddressV4" ? upstream.port : 0).toBe(53);
  expect(upstreamFromResolvConf("search lan\n")).toBeUndefined();
});
