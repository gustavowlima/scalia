// The digest each VM is expected to boot (T073), kept on the VM's row (vm.expected_os_digest). Registration records the
// digest the VM reported when it registered; the boot report reads it back, so a later digest that differs is drift.
// A VM with no recorded digest reads as null, and a report then moves no state (vms/state.ts).
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { ExpectedOsDigest } from "@/agent/boot-report";
import { makePanelDrizzle } from "@/db/client";
import { vm } from "@/db/schema";

// Needs the panel database (PanelDbLive) in the context it is built in. A database failure is a defect, as in the claims.
export const expectedOsDigestPostgres = Layer.effect(
  ExpectedOsDigest,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return {
      digestOf: (vmId) =>
        db
          .select({ digest: vm.expectedOsDigest })
          .from(vm)
          .where(eq(vm.id, vmId))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows[0]?.digest ?? null),
            Effect.orDie,
          ),
      record: (vmId, digest) =>
        db
          .update(vm)
          .set({ expectedOsDigest: digest })
          .where(eq(vm.id, vmId))
          .returning({ id: vm.id })
          .pipe(
            Effect.map(() => undefined),
            Effect.orDie,
          ),
    };
  }),
);
