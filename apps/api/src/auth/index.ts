import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, deviceAuthorization, organization, twoFactor } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/bun-sql";
import { ac, roles } from "@/auth/access";
import * as schema from "@/db/schema";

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
    // ids are uuids, so they match the uuid columns of our organization table and the store's ids.
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: { enabled: true },
    plugins: [
      deviceAuthorization({ verificationUri: "/device" }),
      bearer(),
      twoFactor(),
      organization({ ac, roles, dynamicAccessControl: { enabled: true } }),
      // Expiry is mandatory: a key created without expiresIn gets the default below, never a key that never expires.
      // keyExpiration values follow the plugin reference: defaultExpiresIn in seconds, min and max in days.
      apiKey({
        keyExpiration: { defaultExpiresIn: 60 * 60 * 24 * 90, minExpiresIn: 1, maxExpiresIn: 365 },
      }),
    ],
  });
};
