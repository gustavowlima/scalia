import { describe, expect, test } from "bun:test";
import { checkPublicKey } from "@/signing";

const KEY = new TextEncoder().encode(
  "-----BEGIN PUBLIC KEY-----\nexample\n-----END PUBLIC KEY-----\n",
);
const FINGERPRINT = new Bun.CryptoHasher("sha256").update(KEY).digest("hex");

describe("the public key the import verifies with", () => {
  test("a key whose sha256 is the expected fingerprint is accepted", () => {
    expect(checkPublicKey(KEY, FINGERPRINT)).toEqual({ ok: true });
  });

  test("a key with another fingerprint is refused, with the fix", () => {
    const other = new TextEncoder().encode(
      "-----BEGIN PUBLIC KEY-----\nswapped\n-----END PUBLIC KEY-----\n",
    );
    const check = checkPublicKey(other, FINGERPRINT);
    expect(check.ok).toBe(false);
    if (check.ok) throw new Error("expected a refusal");
    expect(check.cause).toContain("not the expected");
    expect(check.fix).toContain("restore images/cosign.pub from main");
  });

  test("with no fingerprint set, every key is refused: the key ceremony has not run", () => {
    const check = checkPublicKey(KEY, null);
    expect(check.ok).toBe(false);
    if (check.ok) throw new Error("expected a refusal");
    expect(check.fix).toContain("EXPECTED_PUBLIC_KEY_SHA256");
  });
});
