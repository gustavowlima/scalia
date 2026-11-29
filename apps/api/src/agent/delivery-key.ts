// The delivery key a VM registered with (agent.register), kept on its row (vm.delivery_public_key). Certificates and
// secrets are sealed to that key (domains/auto.ts), and the edge source refuses an edge that has none (edge-routes.ts).
// The Postgres adapter is below; the default records nothing, which is what tests and the in-memory mode take.
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { vm } from "@/db/schema";

export class VmDeliveryKey extends Context.Service<
  VmDeliveryKey,
  {
    readonly record: (vmId: string, deliveryPublicKey: string) => Effect.Effect<void>;
  }
>()("api/agent/VmDeliveryKey") {}

export const unrecordedDeliveryKey = Layer.succeed(VmDeliveryKey, {
  record: () => Effect.void,
});

// Needs the panel database (PanelDbLive) in the context it is built in. A database failure is a defect, as in the other
// registration writes: the registration fails and the caller sees a 500, not a half-recorded VM.
export const vmDeliveryKeyPostgres = Layer.effect(
  VmDeliveryKey,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return {
      record: (vmId, deliveryPublicKey) =>
        db
          .update(vm)
          .set({ deliveryPublicKey })
          .where(eq(vm.id, vmId))
          .returning({ id: vm.id })
          .pipe(
            Effect.map(() => undefined),
            Effect.orDie,
          ),
    };
  }),
);
