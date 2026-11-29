import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { AgentOperation } from "@/agent-operations";

// Bug (assessed 2026-11-28, sc004 run): the deploy's awaitHealth step had no way to ask a VM whether a replica answers, so every
// deploy rolled back at that step. replica.health probes one replica at its address, port and health path, and nothing else.
const decode = Schema.decodeUnknownOption(AgentOperation);
const probe = {
  op: "replica.health",
  replicaId: "01a2239f-c46d-7497-87a5-ba79dd33ab22-0",
  address: "10.96.0.34",
  port: 8080,
  path: "/healthz",
};

test("replica.health names a replica address, port and path; a path that is not a plain path is refused", () => {
  expect(Option.isSome(decode(probe))).toBe(true);
  expect(Option.isSome(decode({ ...probe, path: "/healthz;rm -rf /" }))).toBe(false);
  expect(Option.isSome(decode({ ...probe, port: 0 }))).toBe(false);
  expect(Option.isSome(decode({ ...probe, address: "http://10.96.0.34" }))).toBe(false);
});
