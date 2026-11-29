// The address of a replica (replica.ip), the upstream the edge source routes to (domains/edge-routes.ts). ipam.ts
// computes the address from the pair subnet of the replica's (project, environment) and its host number; this file
// writes it to the replica row, the one write a placement makes. ipam.ts stays pure, so the write lives here.
// Nothing calls assignReplicaAddress yet: no code creates a replica row or allocates its address (docs/debt.md).
import { Conflict } from "@scalia/contracts";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { replica } from "@/db/schema";
import { replicaIp } from "@/network/ipam";

export class ReplicaAddress extends Context.Service<
  ReplicaAddress,
  {
    // Fails with a Conflict when no replica row has the id: the placement names the replica it placed.
    readonly record: (replicaId: string, ip: string) => Effect.Effect<void, Conflict>;
  }
>()("api/network/ReplicaAddress") {}

// The address of host number `host` in `pairSubnet` (e.g. "10.96.0.32/27"), written to the replica. Returns the address.
export const assignReplicaAddress = Effect.fnUntraced(function* (
  replicaId: string,
  pairSubnet: string,
  host: number,
) {
  const ip = replicaIp(pairSubnet, host);
  if (!ip.ok) return yield* new Conflict({ cause: ip.cause, fix: ip.fix });
  const addresses = yield* ReplicaAddress;
  yield* addresses.record(replicaId, ip.value);
  return ip.value;
});

// Needs the panel database (PanelDbLive) in the context it is built in. A database failure is a defect.
export const replicaAddressPostgres = Layer.effect(
  ReplicaAddress,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return {
      record: (replicaId, ip) =>
        db
          .update(replica)
          .set({ ip, updatedAt: new Date() })
          .where(eq(replica.id, replicaId))
          .returning({ id: replica.id })
          .pipe(
            Effect.orDie,
            Effect.flatMap((rows) =>
              rows.length === 0
                ? Effect.fail(
                    new Conflict({
                      cause: `no replica ${replicaId} is recorded, so its address cannot be written`,
                      fix: "Create the replica row before placing it",
                    }),
                  )
                : Effect.void,
            ),
          ),
    };
  }),
);
