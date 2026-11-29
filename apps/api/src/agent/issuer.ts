// The agent certificate issuer (ADR-022, RNF-03): signs the CSR key of a VM with the intermediate CA, for registration
// and for the 24-hour renewal on agent.sync. The panel refuses to sign for a VM it has revoked or decommissioned, so a
// retired VM cannot renew itself.
// The store and the CA signing are Promise-based, so they are awaited inside Effect.tryPromise here, the boundary
// for this module (the rest of the flow stays Effect).

import type * as x509 from "@peculiar/x509";
import type { AgentRefusal, RenewedCertificate } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { AgentHub } from "@/agent/hub";
import { CertificateIssuer } from "@/agent/rpc";
import { type CaKeys, importAgentPublicKey, issueAgentCert } from "@/pki/ca";
import { PanelStore, type Store } from "@/rpc/store";

export type IntermediateCa = { readonly cert: x509.X509Certificate; readonly keys: CaKeys };

const refuse = (cause: string): AgentRefusal => ({ _tag: "AgentRefusal", cause });

// Signs one CSR key for one VM. Exported for the registration route, which renews through the same service.
export const signFor = (
  intermediate: IntermediateCa,
  store: Store,
  revoked: boolean,
  vmId: string,
  csrPublicKeyPem: string,
): Effect.Effect<RenewedCertificate, AgentRefusal> =>
  Effect.gen(function* () {
    if (revoked) return yield* Effect.fail(refuse(`the certificate of VM ${vmId} was revoked`));
    const vm = yield* Effect.promise(() => store.vms.get(vmId));
    if (vm?.state === "decommissioned")
      return yield* Effect.fail(refuse(`VM ${vmId} is decommissioned and cannot renew`));
    const publicKey = yield* Effect.tryPromise({
      try: () => importAgentPublicKey(csrPublicKeyPem),
      catch: () => refuse("the CSR public key is not a P-256 public key in PEM form"),
    });
    const certificate = yield* Effect.tryPromise({
      try: () => issueAgentCert(intermediate, publicKey, vmId),
      catch: () => refuse("signing the agent certificate failed"),
    });
    return {
      certificatePem: certificate.toString("pem"),
      notBefore: certificate.notBefore.toISOString(),
      notAfter: certificate.notAfter.toISOString(),
    };
  });

// The CertificateIssuer layer. The intermediate CA is loaded once by the process (index.ts) and passed in.
export const certificateIssuerLayer = (intermediate: IntermediateCa) =>
  Layer.effect(
    CertificateIssuer,
    Effect.gen(function* () {
      const store = yield* PanelStore;
      const hub = yield* AgentHub;
      return {
        renew: (vmId, csrPublicKeyPem) =>
          Effect.gen(function* () {
            const revoked = yield* hub.isRevoked(vmId);
            return yield* signFor(intermediate, store, revoked, vmId, csrPublicKeyPem);
          }),
      };
    }),
  );
