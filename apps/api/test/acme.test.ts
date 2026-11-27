import { expect, test } from "bun:test";
import { Conflict, ValidationError } from "@scalia/contracts";
import type { Http01Input } from "@/domains/acme";
import { planHttp01Challenge } from "@/domains/acme";

const TOKEN = "A".repeat(43);
const THUMBPRINT = "B".repeat(43);
const edges = [
  { id: "edge-fra-1", healthy: true },
  { id: "edge-fra-2", healthy: true },
  { id: "edge-sao-1", healthy: false },
];
const base: Http01Input = {
  host: "App.Example.com",
  token: TOKEN,
  accountThumbprint: THUMBPRINT,
  status: "verified",
  edges,
};

test("the plan lists one entry per healthy edge with the token and key authorization", () => {
  const plan = planHttp01Challenge(base);
  expect(plan.map((entry) => entry.edgeId)).toEqual(["edge-fra-1", "edge-fra-2"]);
  for (const entry of plan) {
    expect(entry.kind).toBe("acme-http-01");
    expect(entry.host).toBe("app.example.com");
    expect(entry.token).toBe(TOKEN);
    expect(entry.keyAuthorization).toBe(`${TOKEN}.${THUMBPRINT}`);
    expect(entry.path).toBe(`/.well-known/acme-challenge/${TOKEN}`);
  }
});

test("the plan carries no certificate request, only desired-state challenge entries", () => {
  const serialized = JSON.stringify(planHttp01Challenge(base));
  expect(serialized).not.toMatch(/certificate|finalize|newOrder|csr/i);
  for (const entry of planHttp01Challenge(base))
    expect(Object.keys(entry).sort()).toEqual(
      ["edgeId", "host", "keyAuthorization", "kind", "path", "token"].sort(),
    );
});

test("the plan refuses a host whose domain status is not verified", () => {
  for (const status of ["pending_verification", "issuing", "active", "renewing"] as const)
    expect(() => planHttp01Challenge({ ...base, status })).toThrow(Conflict);
});

test("the plan refuses an empty edge list and a list with no healthy edge", () => {
  expect(() => planHttp01Challenge({ ...base, edges: [] })).toThrow(ValidationError);
  expect(() => planHttp01Challenge({ ...base, edges: [{ id: "edge-x", healthy: false }] })).toThrow(
    Conflict,
  );
});

test("the plan refuses a token that is not 43 base64url characters", () => {
  for (const token of ["A".repeat(42), "A".repeat(44), `${"A".repeat(42)}+`, `${"A".repeat(42)}=`])
    expect(() => planHttp01Challenge({ ...base, token })).toThrow(ValidationError);
});

test("the plan refuses an invalid host and an edge id listed twice", () => {
  expect(() => planHttp01Challenge({ ...base, host: "localhost" })).toThrow(ValidationError);
  const twice = [
    { id: "edge-fra-1", healthy: true },
    { id: "edge-fra-1", healthy: true },
  ];
  expect(() => planHttp01Challenge({ ...base, edges: twice })).toThrow(ValidationError);
});
