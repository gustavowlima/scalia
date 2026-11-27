// Signature gate at the agent (T037, RNF-04, ADR-008). An image runs only when one of its signatures
// verifies against a key the organization trusts. The verifier is injected (cosign in production)
// and receives only the digest reference, never a tag. This module starts no process.

// Same rule as exec/quadlet.ts: repository@sha256:<64 hex>. Tags are refused.
const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;

export type SignatureCheck = {
  readonly digestReference: string;
  readonly signature: string;
  readonly key: string;
};

export type VerifyInput = {
  readonly digestReference: string;
  readonly signatureEvidence: ReadonlyArray<string>;
  readonly organizationKeys: ReadonlyArray<string>;
  readonly verifier: (check: SignatureCheck) => boolean | Promise<boolean>;
};

export type ImageRefusal = {
  readonly kind:
    | "not_digest_pinned"
    | "no_trusted_keys"
    | "missing_signature"
    | "untrusted_signature"
    | "verifier_failed";
  readonly cause: string;
  readonly fix: string;
};

export type VerifyOutcome =
  | { readonly ok: true; readonly value: { readonly digestReference: string } }
  | { readonly ok: false; readonly error: ImageRefusal };

const refuse = (kind: ImageRefusal["kind"], cause: string, fix: string): VerifyOutcome => ({
  ok: false,
  error: { kind, cause, fix },
});

export const verifyImageSignature = async (input: VerifyInput): Promise<VerifyOutcome> => {
  const { digestReference, signatureEvidence, organizationKeys, verifier } = input;
  if (!PINNED_IMAGE.test(digestReference))
    return refuse(
      "not_digest_pinned",
      `reference "${digestReference}" is not pinned by digest; tags are refused`,
      "reference the image as repository@sha256:<64 hex> from the build output",
    );
  if (organizationKeys.length === 0)
    return refuse(
      "no_trusted_keys",
      "the organization has no trusted signing key, so no signature can be accepted",
      "register the organization public key before deploying",
    );
  if (signatureEvidence.length === 0)
    return refuse(
      "missing_signature",
      `image ${digestReference} has no signature`,
      "sign the image digest with the organization key and publish the signature",
    );
  for (const signature of signatureEvidence) {
    for (const key of organizationKeys) {
      let verified: boolean;
      try {
        verified = (await verifier({ digestReference, signature, key })) === true;
      } catch (error) {
        return refuse(
          "verifier_failed",
          `signature check for ${digestReference} failed: ${error instanceof Error ? error.message : String(error)}`,
          "check that the verifier can read the key and the signature, then retry the deploy",
        );
      }
      if (verified) return { ok: true, value: { digestReference } };
    }
  }
  return refuse(
    "untrusted_signature",
    `no signature of ${digestReference} verifies against an organization key`,
    "sign the image with a key the organization trusts, or add that key to the trusted list",
  );
};
