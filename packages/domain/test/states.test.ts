import { expect, test } from "bun:test";
import { Schema } from "effect";
import { ImageDigest, Port, Slug } from "@/schemas";
import { canPresentChallenge, canTransition, DeployPhase, DomainStatus, VmState } from "@/states";

test("a failed health check cannot jump straight to done", () => {
  expect(canTransition(DeployPhase, "health_wait", "done")).toBe(false);
  expect(canTransition(DeployPhase, "health_wait", "rolling_back")).toBe(true);
});

test("a renewal of an active domain runs in renewing and returns to active", () => {
  expect(canTransition(DomainStatus, "active", "renewing")).toBe(true);
  expect(canTransition(DomainStatus, "renewing", "active")).toBe(true);
  expect(canTransition(DomainStatus, "pending_verification", "renewing")).toBe(false);
});

test("a failed renewal is retried from renewal_failed, and an interrupted one runs again from renewing", () => {
  expect(canTransition(DomainStatus, "active", "renewal_failed")).toBe(false);
  expect(canTransition(DomainStatus, "renewal_failed", "renewing")).toBe(true);
  expect(canTransition(DomainStatus, "renewing", "renewing")).toBe(true);
  expect(canTransition(DomainStatus, "renewal_failed", "active")).toBe(false);
});

// A first issuance runs in issuing (from verified), and its order presents the challenge there; a renewal runs in renewing.
test("an HTTP-01 challenge is presented only for a first issuance or a renewal", () => {
  expect(canPresentChallenge("verified")).toBe(true);
  expect(canPresentChallenge("issuing")).toBe(true);
  expect(canPresentChallenge("renewing")).toBe(true);
  for (const status of ["pending_verification", "active", "renewal_failed"] as const)
    expect(canPresentChallenge(status)).toBe(false);
});

// A first issuance that fails returns to verified, so the daily job tries it again.
test("a failed first issuance goes back to verified", () => {
  expect(canTransition(DomainStatus, "issuing", "verified")).toBe(true);
  expect(canTransition(DomainStatus, "issuing", "active")).toBe(true);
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
