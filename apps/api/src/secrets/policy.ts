import type { Role } from "@/authz/policy";
import { can } from "@/authz/policy";

export const REVEAL_MFA_WINDOW_MS = 15 * 60 * 1000;

export type RevealRefusal = {
  readonly reason: "ROLE_NOT_PERMITTED" | "MFA_MISSING" | "MFA_STALE";
  readonly cause: string;
  readonly fix: string;
};

// Plain data so the caller can write it to the audit trail. This function writes nothing itself.
export type RevealDecision = {
  readonly allowed: boolean;
  readonly role: Role;
  readonly mfaAgeSeconds: number | null;
  readonly refusal: RevealRefusal | null;
  readonly evaluatedAt: string;
};

export type RevealRequest = { readonly role: Role; readonly recentMfaAt: Date | null };

// The role matrix grants "reveal-secret" to owner, admin and secret-reader only (authz/policy.ts).
const refusalFor = (role: Role, mfaAgeMs: number | null): RevealRefusal | null => {
  if (!can(role, "reveal-secret")) {
    return {
      reason: "ROLE_NOT_PERMITTED",
      cause: `role "${role}" cannot reveal secrets`,
      fix: "Ask an owner, admin or secret-reader to reveal the value",
    };
  }
  if (mfaAgeMs === null) {
    return {
      reason: "MFA_MISSING",
      cause: "no two-factor verification is recorded for this session",
      fix: "Complete two-factor authentication, then retry the reveal",
    };
  }
  if (mfaAgeMs < 0 || mfaAgeMs > REVEAL_MFA_WINDOW_MS) {
    return {
      reason: "MFA_STALE",
      cause:
        mfaAgeMs < 0
          ? "the two-factor timestamp is later than now (clock skew or a bad record)"
          : "the last two-factor verification is older than 15 minutes",
      fix: "Complete two-factor authentication again, then retry the reveal",
    };
  }
  return null;
};

export const canRevealSecret = (
  { role, recentMfaAt }: RevealRequest,
  now: Date,
): RevealDecision => {
  const mfaAgeMs = recentMfaAt === null ? null : now.getTime() - recentMfaAt.getTime();
  const refusal = refusalFor(role, mfaAgeMs);
  return {
    allowed: refusal === null,
    role,
    mfaAgeSeconds: mfaAgeMs === null ? null : Math.floor(mfaAgeMs / 1000),
    refusal,
    evaluatedAt: now.toISOString(),
  };
};
