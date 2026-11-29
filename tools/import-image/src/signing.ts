// The public key the import verifies with (T092, finding 10). images/cosign.pub is read from the checkout, so a branch
// could replace it. The tool carries the fingerprint the key ceremony produced and refuses any other key. The signing
// job runs only from main (the environment's branch rule), so this constant is reviewed like the rest of main.
// null until the ceremony: every import that signs is refused. Set it to the output of `sha256sum images/cosign.pub`
// in the same reviewed commit that adds the key (docs/operations/ci.md).
export const EXPECTED_PUBLIC_KEY_SHA256: string | null = null;

export type KeyCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// The fingerprint is the sha256 of the file's bytes, the value `sha256sum` prints, so the operator can check it by hand.
export const checkPublicKey = (
  bytes: Uint8Array,
  expected: string | null = EXPECTED_PUBLIC_KEY_SHA256,
): KeyCheck => {
  if (expected === null)
    return {
      ok: false,
      cause: "the expected public key fingerprint is not set in tools/import-image/src/signing.ts",
      fix: "run the key ceremony, commit images/cosign.pub, and set EXPECTED_PUBLIC_KEY_SHA256 to its sha256sum (docs/operations/ci.md)",
    };
  const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (actual !== expected)
    return {
      ok: false,
      cause: `images/cosign.pub has sha256 ${actual}, not the expected ${expected}`,
      fix: "restore images/cosign.pub from main; if the key was rotated on purpose, change the expected fingerprint in the same reviewed commit",
    };
  return { ok: true };
};
