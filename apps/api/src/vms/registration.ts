// Registration tokens for VM enrollment (T072, FR-060, RNF-03). Pure: the caller supplies `now`
// (epoch ms) and stores the returned record. Only the SHA-256 hash of the token is kept, so a
// leaked record cannot be replayed.

import { timingSafeEqual } from "node:crypto";
import type { Result } from "@/vms/drain";

export const VM_ROLES = ["worker", "edge", "control", "builder"] as const;
export type VmRole = (typeof VM_ROLES)[number];

export type RegistrationTokenRecord = {
  readonly orgId: string;
  readonly roles: ReadonlyArray<VmRole>;
  readonly tokenHash: string;
  readonly expiresAt: number;
  readonly usedAt: number | null;
  // The existing VM the token enrolls again (spec vm-reenroll). Absent: the token registers a new VM.
  readonly vmId?: string;
};

const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

const isVmRole = (role: string): role is VmRole =>
  (VM_ROLES as ReadonlyArray<string>).includes(role);

const hashToken = (token: string): string => {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(token);
  return hasher.digest("hex");
};

// node:crypto timingSafeEqual, used because Bun has no global constant-time compare.
// Both sides are SHA-256 hex digests, so the length check never depends on secret content.
const sameHash = (left: string, right: string): boolean => {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const createRegistrationToken = (input: {
  readonly orgId: string;
  readonly roles: ReadonlyArray<string>;
  readonly expiresAt: number;
  readonly now: number;
  // Absent or undefined: a token for a new VM. The record holds the token's hash only; the plain token is returned once.
  readonly vmId?: string | undefined;
}): Result<{ readonly token: string; readonly record: RegistrationTokenRecord }> => {
  if (input.orgId.trim() === "")
    return {
      ok: false,
      cause: "orgId is empty",
      fix: "Pass the id of the organization that will own the VM",
    };
  if (input.roles.length === 0)
    return {
      ok: false,
      cause: "no VM role was given",
      fix: `Pass at least one role: ${VM_ROLES.join(", ")}`,
    };
  const unknown = input.roles.find((role) => !isVmRole(role));
  if (unknown !== undefined)
    return {
      ok: false,
      cause: `unknown VM role "${unknown}"`,
      fix: `Use only these roles: ${VM_ROLES.join(", ")}`,
    };
  if (!(input.expiresAt > input.now))
    return {
      ok: false,
      cause: "the token expiry is not after now",
      fix: "Set expiresAt to a time after now",
    };
  if (input.expiresAt - input.now > MAX_TTL_MS)
    return {
      ok: false,
      cause: "the token expiry is more than 24 hours from now",
      fix: "Set expiresAt to at most 24 hours from now and issue a new token if needed",
    };

  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    ok: true,
    value: {
      token,
      record: {
        orgId: input.orgId,
        roles: input.roles.filter(isVmRole),
        tokenHash: hashToken(token),
        expiresAt: input.expiresAt,
        usedAt: null,
        ...(input.vmId === undefined ? {} : { vmId: input.vmId }),
      },
    },
  };
};

export const consumeRegistrationToken = (
  record: RegistrationTokenRecord,
  presentedToken: string,
  now: number,
): Result<RegistrationTokenRecord> => {
  if (!sameHash(hashToken(presentedToken), record.tokenHash))
    return {
      ok: false,
      cause: "the presented token does not match this registration",
      fix: "Use the token shown once when it was created, or create a new registration token",
    };
  if (record.usedAt !== null)
    return {
      ok: false,
      cause: `the token was already used at ${record.usedAt}`,
      fix: "Create a new registration token for the next VM",
    };
  if (now >= record.expiresAt)
    return {
      ok: false,
      cause: `the token expired at ${record.expiresAt}`,
      fix: "Create a new registration token and register the VM before it expires",
    };
  return { ok: true, value: { ...record, usedAt: now } };
};
