// Signature gate at the agent (T037, RNF-04, ADR-008). An image runs only when one of its signatures
// verifies against a key the organization trusts. The verifier is injected; cosignVerifier is the production one,
// and it receives only the digest reference, never a tag.
import { Effect, FileSystem, Path } from "effect";
import { onHost } from "@/exec/agent-exec";
import { CommandRunner } from "@/exec/command";
import { fixOf, message } from "@/reconcile/types";

// Same rule as exec/quadlet.ts: repository@sha256:<64 hex>. Tags are refused.
export const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;

export type SignatureCheck = {
  readonly digestReference: string;
  // "" when the caller has no signature in hand (cosign looks the signatures up itself).
  readonly signature: string;
  readonly key: string;
};

export type VerifyInput = {
  readonly digestReference: string;
  // The signatures the caller has. Omitted: cosign finds them in the registry (ADR-026), so the verifier is asked once
  // per trusted key and the missing-signature check does not apply.
  readonly signatureEvidence?: ReadonlyArray<string>;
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
  if (signatureEvidence !== undefined && signatureEvidence.length === 0)
    return refuse(
      "missing_signature",
      `image ${digestReference} has no signature`,
      "sign the image digest with the organization key and publish the signature",
    );
  for (const signature of signatureEvidence ?? [""]) {
    for (const key of organizationKeys) {
      let verified: boolean;
      try {
        verified = (await verifier({ digestReference, signature, key })) === true;
      } catch (error) {
        return refuse(
          "verifier_failed",
          `signature check for ${digestReference} failed: ${message(error)}`,
          fixOf(
            error,
            "check that the verifier can read the key and the signature, then retry the deploy",
          ),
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

// The directory the trusted public keys are staged in for cosign, which reads a key from a file.
const KEY_DIR = "/run/scalia/keys";

// A cosign check that could not finish. The cause is cosign's own output, and the fix is what the operator does about it:
// verifyImageSignature reads the fix from the error (fixOf), so a registry failure is not reported with the re-sign fix.
export class CosignFailure extends Error {
  readonly fix: string;
  constructor(cause: string, fix: string) {
    super(cause);
    this.name = "CosignFailure";
    this.fix = fix;
  }
}

// cosign exits 1 both when no signature of the digest verifies against this key and when it cannot read the signatures at
// all (a registry or auth error). Only the first says "no matching signatures" (or "no signatures found" for an image
// with none), so only that output is "not signed by this key"; every other failure is reported as itself.
const NOT_SIGNED_BY_KEY = /no matching signatures|no signatures found/;

// One cosign check of one digest against one PEM public key (T037). cosign looks the signatures up itself (in the
// registry's referrers, ADR-026), so the signature evidence is not needed here. Exit 0 is a verified signature; a
// "no matching signatures" exit is "not signed by this key"; anything else is a check that failed, not a "no".
// --insecure-ignore-tlog: this deployment signs with a key and no transparency log (spike D4); drop it if Rekor is used.
export const cosignCheck = (
  digestReference: string,
  publicKey: string,
): Effect.Effect<boolean, CosignFailure, CommandRunner | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    // Refused here too, not only in verifyImageSignature: cosign is never handed a tag, whoever calls this.
    if (!PINNED_IMAGE.test(digestReference))
      return yield* Effect.fail(
        new CosignFailure(
          `reference "${digestReference}" is not pinned by digest`,
          "reference the image as repository@sha256:<64 hex> from the build output",
        ),
      );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* CommandRunner;
    const keyFile = path.join(KEY_DIR, `${crypto.randomUUID()}.pub`);
    const staged = "check that agent-exec, running as root, can write under /run/scalia";
    yield* fs
      .makeDirectory(KEY_DIR, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(
          (error) => new CosignFailure(`could not create ${KEY_DIR}: ${error.message}`, staged),
        ),
      );
    yield* fs
      .writeFileString(keyFile, publicKey)
      .pipe(
        Effect.mapError(
          (error) => new CosignFailure(`could not stage the key: ${error.message}`, staged),
        ),
      );
    const result = yield* runner
      .run(["cosign", "verify", "--key", keyFile, "--insecure-ignore-tlog=true", digestReference])
      .pipe(Effect.ensuring(fs.remove(keyFile, { force: true }).pipe(Effect.ignore)));
    if (result.exitCode === 0) return true;
    if (result.exitCode === -1)
      return yield* Effect.fail(
        new CosignFailure(
          `cosign could not run: ${result.output}`,
          "install cosign on this VM and check that `cosign version` runs as root, then send the operation again",
        ),
      );
    if (NOT_SIGNED_BY_KEY.test(result.output)) return false;
    return yield* Effect.fail(
      new CosignFailure(
        `cosign could not read the signatures of ${digestReference}: ${result.output.slice(0, 1000)}`,
        "check that this VM can reach the registry that holds the image and its signatures, and that its registry " +
          "credentials allow reading them, then send the operation again",
      ),
    );
  });

// The Promise boundary: verifyImageSignature awaits its verifier, so the cosign program runs here on the live host.
// A check that cannot run rejects, and verifyImageSignature reports it as verifier_failed.
export const cosignVerifier = (check: SignatureCheck): Promise<boolean> =>
  onHost(cosignCheck(check.digestReference, check.key));
