import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, organization, twoFactor } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/bun-sql";
import { ac, roles } from "@/auth/access";
import { bindSingleOrganization } from "@/auth/active-org";
import { apiTokenAuthenticator } from "@/auth/api-token";
import { deviceAuthorizationPlugin } from "@/auth/device-grant";
import { sessionGuard } from "@/auth/session-guard";
import * as schema from "@/db/schema";
import type { AuthenticatorShape } from "@/rpc/ports";
import type { Store } from "@/rpc/store";

// Identity layer of ADR-036. The secret is passed in by the caller (the server reads BETTER_AUTH_SECRET from the
// environment); this module never holds one. Authorization decisions stay in authz/procedures.ts.
const MIN_SECRET_LENGTH = 32;

export type AuthDb = ReturnType<typeof makeAuthDb>;

// Promise-based Drizzle client for Better Auth. The Effect client in db/client.ts returns Effects, which the adapter cannot await.
export const makeAuthDb = (url: string) => drizzle({ connection: url });

// baseURL is the public address of this API. The device flow builds its absolute verification link from it.
export const createAuth = (options: {
  readonly db: AuthDb;
  readonly secret: string;
  readonly baseURL: string;
}) => {
  if (options.secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `BETTER_AUTH_SECRET is ${options.secret.length} characters, below the minimum of ${MIN_SECRET_LENGTH}. ` +
        "fix: set BETTER_AUTH_SECRET to a random value of at least 32 characters in the environment.",
    );
  }
  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    appName: "Scalia",
    database: drizzleAdapter(options.db, { provider: "pg", schema }),
    databaseHooks: bindSingleOrganization(options.db),
    // ids are uuids, so they match the uuid columns of our organization table and the store's ids.
    // The browser session lives only in this cookie: no script can read it and no other site can send it (FR-003).
    advanced: {
      database: { generateId: "uuid" },
      defaultCookieAttributes: { httpOnly: true, secure: true, sameSite: "strict" },
    },
    emailAndPassword: { enabled: true },
    plugins: [
      deviceAuthorizationPlugin(),
      bearer(),
      sessionGuard(),
      twoFactor(),
      organization({ ac, roles, dynamicAccessControl: { enabled: true } }),
      // Expiry is mandatory: a key created without expiresIn gets the default below, never a key that never expires.
      // keyExpiration values follow the plugin reference: defaultExpiresIn in seconds, min and max in days.
      // Keys are a second credential outside coversRole and the token scope: they are never a session here, and /rpc
      // reads only Authorization and Cookie, never x-api-key (api-token-pg.test.ts refuses one).
      apiKey({
        enableSessionForAPIKeys: false,
        keyExpiration: { defaultExpiresIn: 60 * 60 * 24 * 90, minExpiresIn: 1, maxExpiresIn: 365 },
      }),
    ],
  });
};

// When the session's second factor was checked (secret.reveal needs it within 15 minutes, T054). For a user with 2FA on, the
// two-factor plugin creates the session only after the code is verified, so the session's creation is the check's time. A user
// without 2FA has no check, and an older session is no longer recent: step-up is signing in again.
export const mfaAtOf = (session: {
  readonly user: { readonly twoFactorEnabled?: boolean | null | undefined };
  readonly session: { readonly createdAt: Date };
}): Date | null => (session.user.twoFactorEnabled === true ? session.session.createdAt : null);

// FR-002: a person works only with a second factor on. A session of a user without 2FA is refused for every procedure, with the
// place to turn it on; Better Auth's own routes (sign-in, the 2FA set-up) are outside RPC and stay open to that session.
export const NO_SECOND_FACTOR = {
  cause: "this account has no second factor, and the panel requires one for every person",
  fix: "Open Account > Security in the panel and set up two-factor authentication, then sign in again",
} as const;

// Resolves the caller of an RPC request from the Better Auth session: a bearer session token (bearer plugin) or the
// browser's Cookie header. The bearer value is never read as a cookie.
export const sessionAuthenticator = (auth: ReturnType<typeof createAuth>) => {
  const userOf = async (headers: Headers) => {
    const session = await auth.api.getSession({ headers });
    if (session === null) return null;
    if (session.user.twoFactorEnabled !== true) return NO_SECOND_FACTOR;
    return { userId: session.user.id, recentMfaAt: mfaAtOf(session) };
  };
  return {
    bearer: (token: string) => userOf(new Headers({ authorization: `Bearer ${token}` })),
    cookie: (cookieHeader: string) => userOf(new Headers({ cookie: cookieHeader })),
  };
};

// The panel's authenticator. The browser's cookie is a session and nothing else. A bearer token is an API token when its
// hash is stored (a revoked or expired token is refused with its cause); any other bearer value is a session token of the
// CLI, which goes to Better Auth. Without auth (no BETTER_AUTH_SECRET) sessions are refused, tokens still work.
export const panelAuthenticator = (
  store: Store,
  auth: ReturnType<typeof createAuth> | undefined,
): AuthenticatorShape => {
  const tokens = apiTokenAuthenticator(store);
  const sessions = auth === undefined ? undefined : sessionAuthenticator(auth);
  return {
    authenticate: async (token) => {
      const apiToken = await tokens.authenticate(token);
      return apiToken ?? (sessions === undefined ? null : sessions.bearer(token));
    },
    authenticateCookie: async (cookieHeader) =>
      sessions === undefined ? null : sessions.cookie(cookieHeader),
  };
};
