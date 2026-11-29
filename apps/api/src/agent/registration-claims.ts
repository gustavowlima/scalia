// The single-use claim of a registration token (FR-060). The token's hash is the key of one claim, and a claim is written
// once: the first registration that claims a hash wins, every later one for the same hash loses. The claim is kept in
// the database (Postgres adapter) so a panel restart does not make a used token usable again.
//
// Invariant the adapters rely on: at most one row per token_hash, enforced by its primary key. The Postgres claim is
// one INSERT ... ON CONFLICT DO NOTHING; it reports whether its own row was the one written, so two concurrent
// registrations cannot both see true. The in-memory adapter does the same test-and-set in one synchronous step.
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { registrationClaim } from "@/db/schema";

export type RegistrationClaimShape = {
  // True when the hash has a claim already, whoever made it.
  readonly isClaimed: (tokenHash: string) => Effect.Effect<boolean>;
  // True only for the call whose insert wrote the claim. A failed write is a defect (the request fails with a 500):
  // the token is not claimed, so it can be presented again.
  readonly claim: (input: {
    readonly tokenHash: string;
    readonly vmId: string;
    readonly now: number;
  }) => Effect.Effect<boolean>;
};

export class RegistrationClaims extends Context.Service<
  RegistrationClaims,
  RegistrationClaimShape
>()("api/agent/RegistrationClaims") {}

// Tests and the in-memory mode. Each layer build has its own set, so one test cannot see another's claims.
export const registrationClaimsMemory = Layer.sync(RegistrationClaims, () => {
  const claimed = new Set<string>();
  return {
    isClaimed: (tokenHash) => Effect.sync(() => claimed.has(tokenHash)),
    claim: ({ tokenHash }) =>
      Effect.sync(() => {
        if (claimed.has(tokenHash)) return false;
        claimed.add(tokenHash);
        return true;
      }),
  };
});

// Needs the panel database (PanelDbLive) in the context it is built in. The row written is the single claim of the hash.
export const registrationClaimsPostgres = Layer.effect(
  RegistrationClaims,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return {
      isClaimed: (tokenHash) =>
        db
          .select({ tokenHash: registrationClaim.tokenHash })
          .from(registrationClaim)
          .where(eq(registrationClaim.tokenHash, tokenHash))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.orDie,
          ),
      claim: ({ tokenHash, vmId, now }) =>
        db
          .insert(registrationClaim)
          .values({ tokenHash, vmId, claimedAt: new Date(now) })
          .onConflictDoNothing({ target: registrationClaim.tokenHash })
          .returning({ tokenHash: registrationClaim.tokenHash })
          .pipe(
            Effect.map((rows) => rows.length === 1),
            Effect.orDie,
          ),
    };
  }),
);
