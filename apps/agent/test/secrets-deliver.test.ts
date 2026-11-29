import { expect, test } from "bun:test";
import { deliverToVm, seal, versionAad } from "@scalia/delivery";
import { Effect } from "effect";
import { DELIVERY_KEY_NAME, provisionKeyPair } from "@/exec/keys";
import { deliverForOperation } from "@/exec/secrets-deliver";
import { fakeHost } from "./support/fake-host";

// T056 (gap found on 2026-11-29): the panel's secrets never reached a VM. secrets.deliver opens the bundle with the VM's
// sealed delivery key, seals the values into the vault and writes the unit's files.
const sealedVersion = async (key: Uint8Array<ArrayBuffer>, name: string, value: string) => {
  const binding = `service:svc-1/${name}`;
  return {
    name,
    version: 1,
    binding,
    sealed: await seal(key, new TextEncoder().encode(value), versionAad(binding, 1)),
  };
};

test("a bundle sealed to the VM's delivery key is opened and written as the unit's files", async () => {
  const host = fakeHost();
  const dir = await Effect.runPromise(
    Effect.gen(function* () {
      const keys = yield* provisionKeyPair(DELIVERY_KEY_NAME, "ECDH");
      const dek = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
      const bundle = yield* Effect.promise(async () =>
        deliverToVm(keys.publicRaw, [await sealedVersion(dek, "API_KEY", "s3cr3t-value")], dek),
      );
      return yield* deliverForOperation({
        op: "secrets.deliver",
        unit: "api-1",
        uid: 10000,
        bundle,
      });
    }).pipe(Effect.provide(host.layer)),
  );
  expect(dir).toBe("/run/scalia/secrets/api-1");
  expect(host.files).toContainEqual(["/run/scalia/secrets/api-1/API_KEY", "s3cr3t-value"]);
});

test("a VM with no delivery key refuses, and writes nothing", async () => {
  const host = fakeHost();
  const refusal = await Effect.runPromise(
    deliverForOperation({
      op: "secrets.deliver",
      unit: "api-1",
      uid: 10000,
      bundle: { v: 1, ephemeralPublicKey: "AAAA", items: [] },
    }).pipe(Effect.provide(host.layer), Effect.flip),
  );
  expect(refusal.cause).toContain(DELIVERY_KEY_NAME);
  expect(host.files).toEqual([]);
});
