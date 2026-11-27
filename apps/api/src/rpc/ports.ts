import { Unauthenticated } from "@scalia/contracts";
import { Context, Effect } from "effect";
import type { Steps } from "@/deploy/operation";

// Who is calling. Resolved from the Authorization header of each request.
export type Principal = { readonly userId: string; readonly recentMfaAt: Date | null };

// Resolves a bearer token to a principal, or null when the token is unknown, expired or revoked.
export type AuthenticatorShape = {
  readonly authenticate: (token: string) => Promise<Principal | null>;
};

export class Authenticator extends Context.Service<Authenticator, AuthenticatorShape>()(
  "api/rpc/Authenticator",
) {}

// ponytail: sessions and API tokens are not issued yet (T047/T048), so every token is refused, as before this change.
export const denyAllAuthenticator: AuthenticatorShape = { authenticate: async () => null };

export const bearerToken = (authorization: string | undefined): string | undefined =>
  authorization?.match(/^Bearer (\S+)$/)?.[1];

// Resolves the caller of one RPC request from its headers. The HTTP gate in server.ts already refuses unknown tokens;
// handlers repeat the lookup so each one gets its principal from the request it serves.
export const callerOf = (
  authenticator: AuthenticatorShape,
  headers: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const token = bearerToken(headers.authorization);
    const principal =
      token === undefined ? null : yield* Effect.promise(() => authenticator.authenticate(token));
    if (principal === null) {
      return yield* Effect.fail(
        new Unauthenticated({
          cause: "The request has no valid bearer token in the Authorization header.",
          fix: "Send 'Authorization: Bearer <token>' with a token issued by the panel.",
        }),
      );
    }
    return principal;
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
