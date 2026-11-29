// API tokens (spec 002-web FR-030, FR-043; 001 FR-004). The plain token is 256 random bits, shown once by apiToken.create;
// only its SHA-256 is stored (members/rules.ts). The authenticator looks the token up by that hash (a unique index) and
// compares the stored hash with the presented one in constant time.
import { timingSafeEqual } from "node:crypto";
import { coversRole } from "@/authz/policy";
import { hashApiToken, verifyApiTokenExpiry } from "@/members/rules";
import { grantsOf, scopeTarget } from "@/rpc/access";
import type { AuthRefusal, Principal } from "@/rpc/ports";
import type { Store } from "@/rpc/store";

// The plain token, returned once by apiToken.create. The caller stores only hashApiToken of it.
export const mintApiToken = (): string => crypto.getRandomValues(new Uint8Array(32)).toHex();

// node:crypto timingSafeEqual, as in vms/registration.ts: Bun has no global constant-time compare.
// Both sides are SHA-256 hex digests, so the length check never depends on secret content.
const sameHash = (stored: string, presented: string): boolean => {
  const a = new TextEncoder().encode(stored);
  const b = new TextEncoder().encode(presented);
  return a.length === b.length && timingSafeEqual(a, b);
};

// Resolves an API token to the principal it acts as: its owner, with the token's role and scope. The role is the token's,
// but only while the owner's current role covers it, so a demoted owner also narrows the tokens they created.
export const apiTokenAuthenticator = (store: Store, now: () => Date = () => new Date()) => ({
  // null when no token has this hash: the credential may be a session token, which the caller tries next.
  authenticate: async (token: string): Promise<Principal | AuthRefusal | null> => {
    const hash = hashApiToken(token);
    const record = await store.apiTokens.byHash(hash);
    if (record === undefined || !sameHash(record.tokenHash, hash)) return null;
    const live = verifyApiTokenExpiry(
      new Date(record.expiresAt),
      now(),
      record.revokedAt !== undefined,
    );
    if (!live.ok) return { cause: live.cause, fix: live.fix };
    // Tokens created before the owner column existed have no owner to check the role against: refused, not guessed.
    if (record.ownerUserId === undefined)
      return {
        cause: "The API token has no recorded owner, so its role cannot be checked.",
        fix: "Issue a new token in the panel.",
      };
    // API tokens carry an organization or a project only (apiToken.create refuses a service scope).
    if (record.scope.scopeType === "service")
      return {
        cause: "The API token is scoped to a service, which tokens do not carry.",
        fix: "Issue a token for the organization or project in the panel.",
      };
    const target = await scopeTarget(store, record.scope);
    if (target.orgId === "")
      return {
        cause: "The scope of the API token no longer exists.",
        fix: "Issue a new token for an existing organization or project.",
      };
    const ownerRoles = (await grantsOf(store, record.ownerUserId, target)).map((g) => g.role);
    if (!ownerRoles.some((ownerRole) => coversRole(ownerRole, record.role)))
      return {
        cause: `The owner's role no longer covers the token's role "${record.role}".`,
        fix: "Ask an owner or admin to restore the owner's role, or issue a new token.",
      };
    return {
      userId: record.ownerUserId,
      recentMfaAt: null,
      token: {
        role: record.role,
        scope: {
          orgId: target.orgId,
          scopeType: record.scope.scopeType,
          scopeId: record.scope.scopeId,
        },
      },
    };
  },
});
