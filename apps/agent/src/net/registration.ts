// Agent registration (T028, FR-060, RF-50). The VM sends its one-time registration token, the public half of its CSR key,
// its capabilities, the OS image digest, and the two public keys the panel needs (the P-256 delivery key and the WireGuard
// key). The shapes are the contract's (packages/contracts/src/agent.ts): the panel decodes the same schema. This module
// keeps no state: the token appears only in the request body, and no refusal message echoes it.

import {
  AGENT_REGISTER_PATH,
  type AgentRegistrationRequest,
  type AgentRegistrationResponse,
  DeliveryPublicKey,
  WireguardPublicKey,
} from "@scalia/contracts";
import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { ExecLinkError, ExecLinkService } from "@/net/exec-link";
import { certificateWindow } from "@/net/renew-loop";
import type { CertificateWindow } from "@/net/renewal";
import { buildBootReport, type Capabilities, OS_DIGEST } from "@/net/report";
import type { Refusal, Result } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export const MAX_TOKEN_CHARS = 256;

export type RegistrationRequest = AgentRegistrationRequest;
export type RegistrationResponse = AgentRegistrationResponse;

export type RegistrationRefusal = Refusal<
  | "empty-token"
  | "token-too-long"
  | "invalid-csr"
  | "invalid-keys"
  | "missing-os-digest"
  | "invalid-report"
  | "keys"
  | "transport"
  | "invalid-response"
  | "missing-certificate"
>;

const PUBLIC_KEY_PEM = /^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/;

export const buildRegistrationRequest = (input: {
  readonly registrationToken: string;
  readonly csrPublicKeyPem: string;
  readonly hardware: Capabilities;
  readonly osDigest: string | undefined;
  readonly deliveryPublicKey: string;
  readonly wireguardPublicKey: string;
}): Result<RegistrationRequest, RegistrationRefusal> => {
  const { registrationToken: token, csrPublicKeyPem, osDigest } = input;
  if (token.trim() === "")
    return fail(
      "empty-token",
      "the registration token is empty",
      "use the token that vm.createRegistrationToken returned once",
    );
  if (token.length > MAX_TOKEN_CHARS)
    return fail(
      "token-too-long",
      `the registration token is longer than ${MAX_TOKEN_CHARS} characters`,
      "send the token exactly as it was issued, without added text",
    );
  if (!PUBLIC_KEY_PEM.test(csrPublicKeyPem))
    return fail(
      "invalid-csr",
      "the CSR public key is not a PEM public key",
      "generate the key pair on the VM and send the public half in PEM form",
    );
  if (!Schema.is(DeliveryPublicKey)(input.deliveryPublicKey))
    return fail(
      "invalid-keys",
      "the delivery public key is not a base64 P-256 point (65 bytes)",
      "send the raw uncompressed P-256 public key of the VM delivery key, base64-encoded",
    );
  if (!Schema.is(WireguardPublicKey)(input.wireguardPublicKey))
    return fail(
      "invalid-keys",
      "the WireGuard public key is not a base64 32-byte key",
      "run wg pubkey on the VM key and send its output",
    );
  if (typeof osDigest !== "string" || osDigest.trim() === "")
    return fail(
      "missing-os-digest",
      "the OS image digest is missing",
      "send the digest of the booted OS image with the registration",
    );
  if (!OS_DIGEST.test(osDigest))
    return fail(
      "invalid-report",
      "osDigest is not 'sha256:' followed by 64 lowercase hex characters",
      "send the digest of the booted OS image as sha256:<64 lowercase hex>",
    );
  // The boot report checks the hardware values and copies only its own fields.
  const report = buildBootReport({ osDigest, capabilities: input.hardware });
  if (!report.ok) return fail("invalid-report", report.cause, report.fix);
  return {
    ok: true,
    value: {
      token,
      csrPublicKeyPem,
      osDigest,
      hardware: report.value.capabilities,
      deliveryPublicKey: input.deliveryPublicKey,
      wireguardPublicKey: input.wireguardPublicKey,
    },
  };
};

const CERTIFICATE_PEM =
  /^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;

// Validates the panel's reply against the contract. Anything outside the three expected fields is refused, never passed on.
export const parseRegistrationResponse = (
  raw: unknown,
): Result<RegistrationResponse, RegistrationRefusal> => {
  if (typeof raw !== "object" || raw === null)
    return fail(
      "invalid-response",
      "the panel reply is not a JSON object",
      "the panel must answer with certificatePem, vmId and panelVersion",
    );
  const reply = raw as Record<string, unknown>;
  const { certificatePem, vmId, panelVersion } = reply;
  if (typeof certificatePem !== "string" || certificatePem === "")
    return fail(
      "missing-certificate",
      "the panel reply has no certificatePem",
      "the panel must return the issued certificate in PEM form; do not store the registration token again",
    );
  if (!CERTIFICATE_PEM.test(certificatePem))
    return fail(
      "invalid-response",
      "certificatePem is not a PEM certificate",
      "the panel must return one PEM certificate block",
    );
  if (typeof vmId !== "string" || vmId === "")
    return fail(
      "invalid-response",
      "the panel reply has no vmId",
      "the panel must return the VM id",
    );
  if (typeof panelVersion !== "string" || panelVersion === "")
    return fail(
      "invalid-response",
      "the panel reply has no panelVersion",
      "the panel must return its version string",
    );
  return { ok: true, value: { certificatePem, vmId, panelVersion } };
};

// A refusal of agent-exec while it provisions the keys or reads the host: the registration cannot be sent without them.
const linkRefusal = (error: ExecLinkError): RegistrationRefusal => ({
  kind: "keys",
  cause: error.cause,
  fix: error.fix,
});

// Registers this VM with the panel. agent-exec makes the keys (WireGuard, delivery, identity) and reads the host; agent-net
// only sends their public halves. The request goes to `<panelUrl>/agent/register` with no client certificate: the single-use
// token protects this path (docs/operations/panel-proxy.md). The reply is the certificate and the VM id, which the caller stores.
export const registerVm = (input: {
  readonly panelUrl: string;
  readonly token: string;
  readonly link: ExecLinkService;
}): Effect.Effect<RegistrationResponse, RegistrationRefusal, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const [keys, host] = yield* Effect.all(
      [
        input.link.keysProvision().pipe(Effect.mapError(linkRefusal)),
        input.link.hostProbe().pipe(Effect.mapError(linkRefusal)),
      ],
      { concurrency: "unbounded" },
    );
    const built = buildRegistrationRequest({
      registrationToken: input.token,
      csrPublicKeyPem: keys.identityPublicPem,
      hardware: host.hardware,
      osDigest: host.osDigest,
      deliveryPublicKey: keys.deliveryPublicKey,
      wireguardPublicKey: keys.wireguardPublicKey,
    });
    if (!built.ok) return yield* Effect.fail(built.error);
    const request = yield* HttpClientRequest.post(`${input.panelUrl}${AGENT_REGISTER_PATH}`).pipe(
      HttpClientRequest.bodyJson(built.value),
      Effect.mapError(
        (error): RegistrationRefusal => ({
          kind: "transport",
          cause: `the registration could not be encoded: ${message(error)}`,
          fix: "report this as an agent bug; the request shape is fixed by the contract",
        }),
      ),
    );
    const client = yield* HttpClient.HttpClient;
    const reply = yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.mapError(
        (error): RegistrationRefusal => ({
          kind: "transport",
          cause: `the panel did not accept the registration: ${message(error)}`,
          fix: "check the panel URL, that the registration token is unused and not expired (24 h), then start the agent again",
        }),
      ),
    );
    const parsed = parseRegistrationResponse(reply);
    if (!parsed.ok) return yield* Effect.fail(parsed.error);
    return parsed.value;
  });

// spec vm-reenroll (FR-004): what agent-net does with its identity at start. No identity: the first registration. A stored
// certificate that has expired, or that cannot be read, cannot open the link again: the VM enrolls again with a token the
// operator issues for it (`scalia vm token --vm <name>`). A valid certificate is kept, and renewed over the link.
const decodeIdentityPem = Schema.decodeUnknownOption(
  Schema.Struct({ certificatePem: Schema.String }),
);
export type RegistrationNeed = "register" | "re-enroll" | "valid";
export const registrationNeed = (
  identityText: string | undefined,
  now: Date,
  windowOf: (pem: string) => CertificateWindow | undefined = certificateWindow,
): RegistrationNeed => {
  if (identityText === undefined) return "register";
  let parsed: unknown;
  try {
    parsed = JSON.parse(identityText);
  } catch {
    return "re-enroll";
  }
  const stored = decodeIdentityPem(parsed);
  const window = Option.isSome(stored) ? windowOf(stored.value.certificatePem) : undefined;
  return window !== undefined && window.notAfter.getTime() > now.getTime() ? "valid" : "re-enroll";
};
