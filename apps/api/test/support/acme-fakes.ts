import "reflect-metadata";
// Fakes for the ACME gateway and the DNS provider. The certificate is a real self-signed X.509 certificate, so the
// flow's notAfter read runs on real DER data; no ACME server or DNS account is contacted.
import * as x509 from "@peculiar/x509";
import { Effect } from "effect";
import type { AcmeAuthorization, AcmeChallenge, AcmeGatewayShape, AcmeOrder } from "@/domains/acme";
import { AcmeFailure } from "@/domains/acme";
import { generateAccountKeyPem } from "@/domains/acme-http";
import type { DnsProviderShape } from "@/domains/auto";
import { DnsProviderFailed } from "@/domains/auto";

export const selfSignedPem = async (notAfter: Date): Promise<string> => {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=test.example",
    notBefore: new Date(Date.now() - 60_000),
    notAfter,
    keys,
  });
  return cert.toString("pem");
};

export const accountKeyPem = generateAccountKeyPem;

// One authorization per identifier. Each offers the challenge types the test asks for, with fixed tokens.
export type FakeGatewayOptions = {
  readonly challengeTypes: ReadonlyArray<"http-01" | "dns-01">;
  readonly certificatePem: string;
  readonly failValidation?: boolean;
  readonly tokenFor?: (identifier: string) => string;
  // The authorizations are already valid (the server reuses a recent validation, RFC 8555 section 7.5).
  readonly validAuthorizations?: boolean;
};

export const fakeGateway = (options: FakeGatewayOptions) => {
  const validated: string[] = [];
  const shape: AcmeGatewayShape = {
    newOrder: (identifiers) =>
      Effect.succeed<AcmeOrder>({
        url: "https://acme.test/order/1",
        status: "pending",
        identifiers: identifiers.map((value) => ({ type: "dns", value })),
        authorizations: identifiers.map((value) => `https://acme.test/authz/${value}`),
        finalize: "https://acme.test/order/1/finalize",
      }),
    authorizations: (order) =>
      Effect.succeed(
        order.identifiers.map(
          (identifier): AcmeAuthorization => ({
            url: `https://acme.test/authz/${identifier.value}`,
            identifier: { type: "dns", value: identifier.value.replace(/^\*\./, "") },
            status: options.validAuthorizations === true ? "valid" : "pending",
            challenges: options.challengeTypes.map((type) => ({
              type,
              url: `https://acme.test/chal/${type}/${identifier.value}`,
              status: "pending",
              token:
                options.tokenFor?.(identifier.value) ?? `${type.replace("-", "")}`.padEnd(43, "T"),
            })),
          }),
        ),
      ),
    keyAuthorization: (challenge: AcmeChallenge) => Effect.succeed(`${challenge.token}.KEYTHUMB`),
    completeAndValidate: (challenge) =>
      options.failValidation
        ? Effect.fail(new AcmeFailure({ cause: "validation failed", fix: "check the record" }))
        : Effect.sync(() => void validated.push(challenge.url)),
    newKeyAndCsr: () =>
      Effect.promise(async () => ({ keyPem: await generateAccountKeyPem(), csrPem: "CSR" })),
    finalize: (order) => Effect.succeed(order),
    certificate: () => Effect.succeed(options.certificatePem),
  };
  return { shape, validated };
};

// A DNS provider that records every call. A record becomes visible to the resolver only after `visibleAfter` reads.
export const fakeDnsProvider = (options: { readonly failSet?: boolean } = {}) => {
  const calls: Array<{ op: "set" | "remove"; name: string; value: string }> = [];
  const records = new Map<string, string[]>();
  const provider: DnsProviderShape = {
    setTxt: (name, value) =>
      options.failSet
        ? Effect.fail(
            new DnsProviderFailed({
              cause: "provider rejected the record",
              fix: "check the API token",
            }),
          )
        : Effect.sync(() => {
            calls.push({ op: "set", name, value });
            records.set(name, [...(records.get(name) ?? []), value]);
          }),
    removeTxt: (name, value) =>
      Effect.sync(() => {
        calls.push({ op: "remove", name, value });
        records.set(
          name,
          (records.get(name) ?? []).filter((v) => v !== value),
        );
      }),
  };
  return { provider, calls, records };
};

// A VM's delivery key as it registers: the raw P-256 point, base64, and the private key that opens a bundle sealed to it.
export const vmDeliveryKey = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();
  return { publicKey, privateKey: pair.privateKey };
};
