import { expect, test } from "bun:test";
import { type AddressSets, parseInternalName, resolve } from "@/net/dns";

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
