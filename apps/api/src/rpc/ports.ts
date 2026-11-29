import { Unauthenticated } from "@scalia/contracts";
import { Context, Effect } from "effect";
import type { Role } from "@/authz/policy";
import type { TokenScope } from "@/authz/procedures";
import type { Steps } from "@/deploy/operation";

// Who is calling. Resolved from the Authorization header of each request. An API token acts as its owner, with the
// token's role (capped by the owner's current role, see auth/api-token.ts) and only inside its scope.
export type Principal = {
  readonly userId: string;
  readonly recentMfaAt: Date | null;
  readonly token?: { readonly role: Role; readonly scope: TokenScope };
};

// Why a credential was refused, in the words the caller needs to fix it (cause and fix, as in every error of the API).
export type AuthRefusal = { readonly cause: string; readonly fix: string };

export const isRefusal = (result: Principal | AuthRefusal | null): result is AuthRefusal =>
  result !== null && "cause" in result;

// Resolves a request's credential to a principal. A refusal names the cause (expired, revoked, unknown); null means the
// credential is not one of ours at all. Two kinds, kept apart so one can never be read as the other: a bearer token, and
// the browser's Cookie header. An authenticator without browser sessions leaves authenticateCookie out and refuses cookies.
export type AuthenticatorShape = {
  readonly authenticate: (token: string) => Promise<Principal | AuthRefusal | null>;
  readonly authenticateCookie?: (cookieHeader: string) => Promise<Principal | AuthRefusal | null>;
};

export class Authenticator extends Context.Service<Authenticator, AuthenticatorShape>()(
  "api/rpc/Authenticator",
) {}

// The default when no authenticator is wired (tests without a store): every credential is refused.
export const denyAllAuthenticator: AuthenticatorShape = { authenticate: async () => null };

// The auth scheme is case-insensitive and separated from the token by spaces or tabs (RFC 9110, section 11.1). Only ASCII
// space and tab count as whitespace: \s also matches Unicode spaces such as U+00A0, which the grammar does not allow.
// The scheme word is the run of token characters at the start of the value. A header selects the bearer branch when
// that word is "bearer" in any case, even if nothing follows it; "Bearertok" is another word and is not bearer.
const BEARER_SCHEME = /^[ \t]*bearer(?![!#$%&'*+.^_`|~0-9A-Za-z-])/i;
const BEARER_TOKEN = /^[ \t]*bearer[ \t]+([^ \t]+)[ \t]*$/i;

export const bearerToken = (authorization: string | undefined): string | undefined =>
  authorization?.match(BEARER_TOKEN)?.[1];

// A header that selects the bearer branch but holds no single token is refused, never read as a missing credential: a
// malformed bearer must not fall through to a session cookie the same request carries.
const malformedBearer: AuthRefusal = {
  cause:
    "The Authorization header uses the Bearer scheme but does not hold exactly one token (it is empty or has a space).",
  fix: "Send 'Authorization: Bearer <token>' with one token and no spaces, or remove the Authorization header to use the browser session.",
};

// Bearer first (CLI and API tokens); otherwise the browser session cookie (D-7). The bearer value is always handed to
// authenticate as a token, whatever it contains. Null when the request has neither, and the authenticator is not asked.
export const authenticateRequest = async (
  authenticator: AuthenticatorShape,
  headers: Readonly<Record<string, string | undefined>>,
): Promise<Principal | AuthRefusal | null> => {
  const authorization = headers.authorization;
  if (authorization !== undefined && BEARER_SCHEME.test(authorization)) {
    const token = bearerToken(authorization);
    return token === undefined ? malformedBearer : authenticator.authenticate(token);
  }
  const cookie = headers.cookie;
  if (cookie === undefined || !cookie.includes("session_token=")) return null;
  return authenticator.authenticateCookie?.(cookie) ?? null;
};

// Resolves the caller of one RPC request from its headers. The HTTP gate in server.ts already refuses unknown tokens;
// handlers repeat the lookup so each one gets its principal from the request it serves.
export const callerOf = (
  authenticator: AuthenticatorShape,
  headers: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const result = yield* Effect.promise(() => authenticateRequest(authenticator, headers));
    if (result !== null && !isRefusal(result)) return result;
    return yield* Effect.fail(
      new Unauthenticated(
        isRefusal(result)
          ? result
          : {
              cause: "The request has no valid bearer token in the Authorization header.",
              fix: "Send 'Authorization: Bearer <token>' with a token issued by the panel.",
            },
      ),
    );
  });

// Supplies the steps of a deploy operation. The VM-side driver lives in apps/agent and is not wired yet.
export type DeployDriver = {
  readonly steps: (serviceId: string, imageDigest: string) => Steps;
};

export class DeployDriverPort extends Context.Service<DeployDriverPort, DeployDriver>()(
  "api/rpc/DeployDriver",
) {}

// Fails closed: every step fails, so a deploy rolls back instead of reporting a success that never happened.
const unavailable = async () => ({
  ok: false as const,
  cause: "no VM driver is connected to the panel, so deploy steps cannot run",
  fix: "connect the agent driver from apps/agent; no release was changed",
});

export const unavailableDeployDriver: DeployDriver = {
  steps: () => ({
    scaleNew: unavailable,
    awaitHealth: unavailable,
    shiftTraffic: unavailable,
    rollback: unavailable,
  }),
};
