// Certificate renewal round (T028, RNF-03): the identity certificate lives 24 h, and the link stops working when it expires.
// Each round reads the certificate in identity.json, and once half its lifetime has passed (renewal.ts) asks the panel for a
// new one with agent.renew, presenting the identity key's public half. The new certificate replaces the old one in the same
// file, atomically; the next connection presents it. A round that cannot renew leaves the file as it was and says why.
import { X509Certificate } from "node:crypto";
import type { RenewedCertificate } from "@scalia/contracts";
import { Effect, FileSystem, type Path, Schema } from "effect";
import type { ExecLinkService } from "@/net/exec-link";
import { IdentityFile } from "@/net/identity";
import { type CertificateWindow, renewWhenDue } from "@/net/renewal";
import { writeTextAtomic } from "@/reconcile/store";
import { message } from "@/reconcile/types";

export type RenewalRoundOutcome =
  | { readonly kind: "kept"; readonly notAfter: Date }
  | { readonly kind: "renewed"; readonly notAfter: Date }
  | { readonly kind: "failed"; readonly cause: string; readonly fix: string };

// Pure: the validity window of a PEM certificate, or undefined when it does not parse.
export const certificateWindow = (pem: string): CertificateWindow | undefined => {
  try {
    const certificate = new X509Certificate(pem);
    const notBefore = new Date(certificate.validFrom);
    const notAfter = new Date(certificate.validTo);
    return Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())
      ? undefined
      : { notBefore, notAfter };
  } catch {
    return undefined;
  }
};

const failed = (cause: string, fix: string): RenewalRoundOutcome => ({
  kind: "failed",
  cause,
  fix,
});

export const renewalRound = <E>(input: {
  readonly identityPath: string;
  readonly link: Pick<ExecLinkService, "keysProvision">;
  // The agent.renew call over the link (main.ts builds it with the current certificate).
  readonly renew: (csrPublicKeyPem: string) => Effect.Effect<RenewedCertificate, E>;
  readonly now: Date;
}): Effect.Effect<RenewalRoundOutcome, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(input.identityPath).pipe(Effect.option);
    if (text._tag === "None")
      return failed(
        `${input.identityPath} cannot be read, so there is no certificate to renew`,
        "register the VM first (SCALIA_REGISTRATION_TOKEN); renewal starts once it has a certificate",
      );
    const identity = Schema.decodeUnknownOption(Schema.fromJsonString(IdentityFile))(text.value);
    if (identity._tag === "None")
      return failed(
        `${input.identityPath} is not an identity file`,
        "remove the file and register the VM again with a new token",
      );
    const window = certificateWindow(identity.value.certificatePem);
    if (window === undefined)
      return failed(
        "the certificate in the identity file does not parse",
        "remove the identity file and register the VM again with a new token",
      );
    const request = input.link.keysProvision().pipe(
      Effect.mapError((error) => ({ cause: error.cause, fix: error.fix })),
      Effect.flatMap((keys) =>
        input.renew(keys.identityPublicPem).pipe(
          Effect.mapError((error) => ({
            cause: `the panel did not renew the certificate: ${message(error)}`,
            fix: "check that the panel is reachable and that this VM was not revoked; the next round tries again",
          })),
        ),
      ),
    );
    const outcome = yield* renewWhenDue(window, input.now, request).pipe(
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    );
    if (!outcome.ok) return failed(outcome.error.cause, outcome.error.fix);
    if (outcome.value.kind === "kept") return { kind: "kept", notAfter: window.notAfter };
    const written = yield* writeTextAtomic(
      input.identityPath,
      JSON.stringify({ ...identity.value, certificatePem: outcome.value.certificatePem }),
    );
    if (!written.ok) return failed(written.error.cause, written.error.fix);
    return { kind: "renewed", notAfter: outcome.value.window.notAfter };
  });
