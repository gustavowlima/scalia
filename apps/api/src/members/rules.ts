// Member and API token rules (T048). Pure functions: RPC and database wiring call them later.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

const DAY_MS = 86_400_000;
const MAX_TOKEN_DAYS = 365;

// An organization must always keep an owner, otherwise nobody can administer it.
export const canRemoveMember = (owners: ReadonlyArray<string>, target: string): Result<null> => {
  const distinct = new Set(owners);
  if (distinct.has(target) && distinct.size === 1)
    return {
      ok: false,
      cause: `member "${target}" is the last owner of the organization`,
      fix: "Promote another member to owner before removing this one",
    };
  return { ok: true, value: null };
};

// Only the hash is stored; the plain token is shown once at creation.
export const hashApiToken = (token: string): string =>
  new Bun.CryptoHasher("sha256").update(token).digest("hex");

// Expiry is mandatory: a token is never created without a bounded lifetime. The instant is checked as given, not rounded:
// the token lives until exactly that instant, and its lifetime from now is between 1 and MAX_TOKEN_DAYS days.
export const checkApiTokenExpiry = (now: Date, expiresAt: Date): Result<null> => {
  const lifetime = expiresAt.getTime() - now.getTime();
  if (Number.isNaN(lifetime) || lifetime < DAY_MS || lifetime > MAX_TOKEN_DAYS * DAY_MS)
    return {
      ok: false,
      cause: `token expiry must be 1 to ${MAX_TOKEN_DAYS} days from now, got ${Number.isNaN(lifetime) ? "no date" : expiresAt.toISOString()}`,
      fix: `Set an expiry between 1 and ${MAX_TOKEN_DAYS} days from now`,
    };
  return { ok: true, value: null };
};

// Whole days, for callers that count days. Same bounds as checkApiTokenExpiry.
export const createApiTokenExpiry = (now: Date, days: number | null | undefined): Result<Date> => {
  if (days === null || days === undefined || !Number.isInteger(days))
    return {
      ok: false,
      cause: `token expiry must be 1 to ${MAX_TOKEN_DAYS} days, got ${days ?? "none"}`,
      fix: `Set an expiry between 1 and ${MAX_TOKEN_DAYS} days`,
    };
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  const checked = checkApiTokenExpiry(now, expiresAt);
  return checked.ok ? { ok: true, value: expiresAt } : checked;
};

// A token is refused at the moment it expires (expiresAt is exclusive).
export const verifyApiTokenExpiry = (expiresAt: Date, now: Date, revoked = false): Result<null> => {
  if (revoked)
    return {
      ok: false,
      cause: "API token was revoked",
      fix: "Issue a new token in the panel and update the client that uses it",
    };
  if (now.getTime() >= expiresAt.getTime())
    return {
      ok: false,
      cause: `API token expired at ${expiresAt.toISOString()}`,
      fix: "Issue a new token in the panel and update the client that uses it",
    };
  return { ok: true, value: null };
};

// The role-change rule (T052, FR-029), decided for member.set: the caller already manages the scope (owner or admin).
//   - Only an owner gives the owner role, or changes the role of someone who is an owner: an admin cannot make an owner, nor
//     demote one.
//   - The organization keeps an owner: the last owner cannot be demoted (the same rule as removal, canRemoveMember).
export const canSetRole = (input: {
  readonly callerIsOwner: boolean;
  readonly owners: ReadonlyArray<string>;
  readonly target: string;
  readonly currentRole: string | undefined;
  readonly nextRole: string;
}): Result<null> => {
  const { callerIsOwner, owners, target, currentRole, nextRole } = input;
  if ((nextRole === "owner" || currentRole === "owner") && !callerIsOwner)
    return {
      ok: false,
      cause: "only an owner can give the owner role or change an owner's role",
      fix: "Ask an owner of the organization to make this change",
    };
  if (currentRole === "owner" && nextRole !== "owner") return canRemoveMember(owners, target);
  return { ok: true, value: null };
};
