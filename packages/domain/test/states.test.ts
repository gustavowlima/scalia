import { expect, test } from "bun:test";
import { Schema } from "effect";
import { ImageDigest, Port, Slug } from "@/schemas";
import { canTransition, DeployPhase, VmState } from "@/states";

test("a failed health check cannot jump straight to done", () => {
  expect(canTransition(DeployPhase, "health_wait", "done")).toBe(false);
  expect(canTransition(DeployPhase, "health_wait", "rolling_back")).toBe(true);
});

test("a decommissioned VM cannot come back", () => {
  expect(canTransition(VmState, "decommissioned", "ready")).toBe(false);
});

test("slugs, ports and digests follow data-model.md", () => {
  expect(Schema.is(Slug)("payments-prod")).toBe(true);
  expect(Schema.is(Slug)("Payments")).toBe(false);
  expect(Schema.is(Port)(65536)).toBe(false);
  expect(Schema.is(ImageDigest)("latest")).toBe(false);
  expect(Schema.is(ImageDigest)(`sha256:${"a".repeat(64)}`)).toBe(true);
});
