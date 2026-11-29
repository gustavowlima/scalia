import { expect, test } from "bun:test";
import { CosignFailure, type SignatureCheck, verifyImageSignature } from "@/exec/verify-image";

const digest = `sha256:${"a".repeat(64)}`;
const reference = `registry.internal/app@${digest}`;
const trusted = "ed25519:trusted";
const untrusted = "ed25519:stranger";

// Accepts only the signature "sig-trusted" made by the trusted key.
const fakeVerifier = (check: SignatureCheck): boolean =>
  check.signature === "sig-trusted" && check.key === trusted;

test("a digest signed by a trusted key is accepted", async () => {
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [trusted],
    verifier: fakeVerifier,
  });
  expect(outcome).toEqual({ ok: true, value: { digestReference: reference } });
});

test("a tag is refused before the verifier is called", async () => {
  let calls = 0;
  const outcome = await verifyImageSignature({
    digestReference: "registry.internal/app:latest",
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [trusted],
    verifier: () => {
      calls += 1;
      return true;
    },
  });
  expect(calls).toBe(0);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.error.kind).toBe("not_digest_pinned");
    expect(outcome.error.cause.length).toBeGreaterThan(0);
    expect(outcome.error.fix.length).toBeGreaterThan(0);
  }
});

test("an empty key list is refused", async () => {
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [],
    verifier: fakeVerifier,
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.kind).toBe("no_trusted_keys");
});

test("a missing signature is refused", async () => {
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: [],
    organizationKeys: [trusted],
    verifier: fakeVerifier,
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.kind).toBe("missing_signature");
});

test("a signature that matches only an untrusted key is refused", async () => {
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-stranger"],
    organizationKeys: [trusted],
    verifier: (check) => check.key === untrusted,
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.kind).toBe("untrusted_signature");
});

test("a verifier that throws is refused with its cause, not accepted", async () => {
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [trusted],
    verifier: () => {
      throw new Error("key unreadable");
    },
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.error.kind).toBe("verifier_failed");
    expect(outcome.error.cause).toContain("key unreadable");
  }
});

test("the verifier is never called with a tag", async () => {
  const seen: string[] = [];
  await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [untrusted, trusted],
    verifier: (check) => {
      seen.push(check.digestReference);
      return fakeVerifier(check);
    },
  });
  expect(seen.length).toBeGreaterThan(0);
  for (const value of seen) expect(value).toMatch(/@sha256:[a-f0-9]{64}$/);
});

test("a check that fails for a reason of its own keeps that reason's fix, not the generic one", async () => {
  const registryFix = "check that this VM can reach the registry, then send the operation again";
  const outcome = await verifyImageSignature({
    digestReference: reference,
    signatureEvidence: ["sig-trusted"],
    organizationKeys: [trusted],
    verifier: () => {
      throw new CosignFailure("cosign could not read the signatures", registryFix);
    },
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.error.kind).toBe("verifier_failed");
    expect(outcome.error.cause).toContain("cosign could not read the signatures");
    expect(outcome.error.fix).toBe(registryFix);
  }
});
