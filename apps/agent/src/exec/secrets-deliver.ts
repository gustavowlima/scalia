// The secrets.deliver operation (T056): opens the panel's bundle with this VM's sealed delivery key and hands it to
// deliverSecrets (secrets.ts), which seals the values into the local vault and writes the unit's files. The delivery key is
// the one certificate.install uses; a VM without it (not registered yet) refuses, and nothing is written.
import type { SecretsDeliverOperation } from "@scalia/contracts";
import { Effect, type FileSystem, type Path } from "effect";
import { DELIVERY_KEY_NAME, provisionKeyPair } from "@/exec/keys";
import type { Redactor } from "@/exec/redact";
import { SealVault } from "@/exec/seal";
import { deliverSecrets } from "@/exec/secrets";

export type DeliveryRefusal = { readonly cause: string; readonly fix: string };

export const deliverForOperation = (
  op: SecretsDeliverOperation,
): Effect.Effect<
  string,
  DeliveryRefusal,
  SealVault | Redactor | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const vault = yield* SealVault;
    const present = yield* vault.exists(DELIVERY_KEY_NAME);
    if (!present)
      return yield* Effect.fail({
        cause: `this VM has no sealed ${DELIVERY_KEY_NAME}, so secrets sealed for it cannot be opened`,
        fix: "register the VM first (SCALIA_REGISTRATION_TOKEN), then deploy again",
      });
    // The key exists (checked above), so provisionKeyPair only opens it.
    const keys = yield* provisionKeyPair(DELIVERY_KEY_NAME, "ECDH");
    return yield* deliverSecrets(op.unit, op.uid, op.bundle, keys.privateKey);
  }).pipe(Effect.mapError((error) => ({ cause: error.cause, fix: error.fix })));
