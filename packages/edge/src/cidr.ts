import { isIP } from "node:net";
import { ValidationError } from "@scalia/contracts";

export type CidrResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: ValidationError };

const invalid = (input: string): CidrResult => ({
  ok: false,
  error: new ValidationError({
    field: "ip",
    cause: `"${input}" is not a valid IP address or CIDR range`,
    fix: "Use an address like 203.0.113.7, an IPv6 address, or a range like 203.0.113.0/24",
  }),
});

// Accepts an exact IPv4/IPv6 address or a CIDR range; returns the trimmed input when valid.
export const parseCidr = (input: string): CidrResult => {
  const parts = input.trim().split("/");
  const addr = parts[0] ?? "";
  const family = isIP(addr);
  if (family === 0 || parts.length > 2) return invalid(input);
  const maxPrefix = family === 4 ? 32 : 128;
  if (parts.length === 1) return { ok: true, value: addr };
  const prefix = Number(parts[1]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) return invalid(input);
  return { ok: true, value: `${addr}/${prefix}` };
};
