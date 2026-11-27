// Agent registration (T028, FR-060, RF-50). The VM sends its one-time registration token, a CSR public key,
// its capabilities and the OS image digest. This module keeps no state: the token appears only in the request
// body it returns, and no refusal message echoes it.

import type { Refusal, Result } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

export const MAX_TOKEN_CHARS = 256;

export type RegistrationRequest = {
  readonly token: string;
  readonly csrPublicKeyPem: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly osDigest: string;
};

export type RegistrationResponse = {
  readonly certificatePem: string;
  readonly vmId: string;
  readonly panelVersion: string;
};

export type RegistrationRefusal = Refusal<
  | "empty-token"
  | "token-too-long"
  | "invalid-csr"
  | "missing-os-digest"
  | "missing-certificate"
  | "invalid-response"
>;

const PUBLIC_KEY_PEM = /^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/;
const CERTIFICATE_PEM =
  /^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;

export const buildRegistrationRequest = (input: {
  readonly registrationToken: string;
  readonly csrPublicKeyPem: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly osDigest: string | undefined;
}): Result<RegistrationRequest, RegistrationRefusal> => {
  const { registrationToken: token, csrPublicKeyPem, capabilities, osDigest } = input;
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
  if (typeof osDigest !== "string" || osDigest.trim() === "")
    return fail(
      "missing-os-digest",
      "the OS image digest is missing",
      "send the digest of the booted OS image with the registration",
    );
  return { ok: true, value: { token, csrPublicKeyPem, capabilities: [...capabilities], osDigest } };
};

// Validates the panel's reply. Anything outside the three expected fields is refused, never passed on.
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
