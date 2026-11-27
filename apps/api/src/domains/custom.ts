// Custom domain rules (T082). Pure functions: domain.add/verify/remove wire them later.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export type TxtRecord = { readonly name: string; readonly value: string };

const MAX_HOST = 253;
// RFC 1123 label: 1 to 63 letters, digits or hyphens, not starting or ending with a hyphen.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

// Accepts a fully qualified domain name only. Returns the lowercased host, since DNS names are case-insensitive.
export const validateCustomHost = (input: string): Result<string> => {
  const host = input.toLowerCase();
  if (host.length > MAX_HOST)
    return refuse(
      `host is ${host.length} characters, the limit is ${MAX_HOST}`,
      "Use a shorter host name",
    );
  if (host.includes("*"))
    return refuse(
      `host "${host}" contains a wildcard`,
      "Register the exact host, for example app.example.com",
    );
  if (host.endsWith("."))
    return refuse(`host "${host}" ends with a trailing dot`, "Remove the trailing dot");
  const labels = host.split(".");
  if (labels.length < 2)
    return refuse(
      `host "${host}" is a single label, not a fully qualified name`,
      "Use a name with a domain, for example app.example.com",
    );
  // A top-level domain is never all digits, so this also rejects IPv4 literals.
  if (/^\d+$/.test(labels.at(-1) ?? ""))
    return refuse(`host "${host}" is an IP address, not a domain name`, "Register a domain name");
  if (!labels.every((label) => LABEL.test(label)))
    return refuse(
      `host "${host}" has a label that is empty, too long, or has characters other than letters, digits and hyphens`,
      "Use 1 to 63 letters, digits or hyphens per label, without a leading or trailing hyphen",
    );
  return { ok: true, value: host };
};

// 32 random bytes (256 bits) as 64 hex characters.
export const newVerificationToken = (): string =>
  crypto.getRandomValues(new Uint8Array(32)).toHex();

// The record the user creates in DNS to prove control of the host.
export const txtRecordFor = (host: string, token: string): TxtRecord => ({
  name: `_scalia-verify.${host}`,
  value: `scalia-verify=${token}`,
});
