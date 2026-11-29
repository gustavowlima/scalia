import { Schema } from "effect";

// Operator init (T021), shared by `scalia init` (apps/cli) and the panel (apps/api). Both ends import these definitions,
// so the KEK file format and the first-admin request are written once.

// ---------------------------------------------------------------------------------------------------------------
// KEK file (ADR-019). `scalia init` writes the key encryption key once to a file with mode 0400, and the panel reads
// it at start. The file holds one header line, the 32-byte key in base64 and a newline, and nothing else.
// TPM sealing (systemd-creds) is a future option; this file is the custody until a TPM exists.

export const KEK_FILE_HEADER = "scalia-kek v1";
export const KEK_FILE_MODE = 0o400;
const KEK_BYTES = 32;

export type KekRefusal = { readonly cause: string; readonly fix: string };

export const encodeKekFile = (key: Uint8Array): string => `${KEK_FILE_HEADER}\n${key.toBase64()}\n`;

const FORMAT_FIX =
  "Restore the file that scalia init wrote, or run scalia init on a fresh install and point SCALIA_KEK_FILE at the new file";

// The key, or the refusal with its cause and fix. A file that is not exactly the format above is refused, never repaired.
export const decodeKekFile = (
  text: string,
):
  | { readonly ok: true; readonly key: Uint8Array<ArrayBuffer> }
  | ({ readonly ok: false } & KekRefusal) => {
  const lines = text.split("\n");
  if (lines.length !== 3 || lines[2] !== "" || lines[0] !== KEK_FILE_HEADER)
    return {
      ok: false,
      cause: `the KEK file is not in the "${KEK_FILE_HEADER}" format (header line, base64 key, newline)`,
      fix: FORMAT_FIX,
    };
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = Uint8Array.fromBase64(lines[1] ?? "");
  } catch {
    return { ok: false, cause: "the KEK file's key is not valid base64", fix: FORMAT_FIX };
  }
  if (key.length !== KEK_BYTES)
    return {
      ok: false,
      cause: `the KEK file holds ${key.length} bytes, the key needs ${KEK_BYTES}`,
      fix: FORMAT_FIX,
    };
  return { ok: true, key };
};

// The cause when the mode lets another user read the file or lets its owner write it, or undefined when the file is
// read-only for its owner and private to them (mode 0400 is the one `scalia init` writes).
export const kekFileModeProblem = (mode: number): string | undefined => {
  const octal = (mode & 0o777).toString(8);
  if ((mode & 0o077) !== 0) return `the KEK file is readable by other users (mode ${octal})`;
  if ((mode & 0o200) !== 0) return `the KEK file is writable by its owner (mode ${octal})`;
  return undefined;
};

// ---------------------------------------------------------------------------------------------------------------
// First administrator. `scalia init` runs apps/api/src/cli/first-admin.ts as a child process and writes this request to
// its stdin, so the password never reaches argv or the environment. The script answers with FirstAdminResult on stdout,
// or with a KekRefusal-shaped FirstAdminRefusal on stderr and exit code 1.

// The top-level domain is letters only, as Better Auth's sign-in requires: an address it refuses would make a first
// administrator who can never sign in (bug init-admin-email-sign-in).
export const ADMIN_EMAIL = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

export const FirstAdminRequest = Schema.Struct({
  organization: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  email: Schema.String.check(Schema.isPattern(ADMIN_EMAIL)),
  password: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(128)),
});
export type FirstAdminRequest = typeof FirstAdminRequest.Type;

export const FirstAdminResult = Schema.Struct({
  userId: Schema.String,
  organizationId: Schema.String,
  organizationSlug: Schema.String,
});
export type FirstAdminResult = typeof FirstAdminResult.Type;

export const FirstAdminRefusal = Schema.Struct({
  cause: Schema.String,
  fix: Schema.String,
});
export type FirstAdminRefusal = typeof FirstAdminRefusal.Type;

// ---------------------------------------------------------------------------------------------------------------
// Agent CA. `scalia init` runs apps/api/src/cli/agent-ca.ts the same way: the request on stdin, the PEMs on stdout (a pipe,
// never a file or argv), a FirstAdminRefusal-shaped refusal on stderr. The CLI writes the files.

export const AgentCaRequest = Schema.Struct({
  rootCommonName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  intermediateCommonName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
export type AgentCaRequest = typeof AgentCaRequest.Type;

export const AgentCaResult = Schema.Struct({
  rootCertificatePem: Schema.String,
  rootKeyPem: Schema.String,
  intermediateCertificatePem: Schema.String,
  intermediateKeyPem: Schema.String,
});
export type AgentCaResult = typeof AgentCaResult.Type;
