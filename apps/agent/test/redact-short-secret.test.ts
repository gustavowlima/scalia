import { expect, test } from "bun:test";
import { deliverToVm, seal, versionAad } from "@scalia/delivery";
import { Cause, Effect, Exit } from "effect";
import { runQuery } from "@/exec/queries";
import { Redactor } from "@/exec/redact";
import { deliverSecrets, restoreSecrets } from "@/exec/secrets";
import { fakeHost } from "./support/fake-host";

// FR-042 (ADR-034): a secret the redactor cannot match exactly would reach the panel's log lines. Such a secret is refused at
// delivery, by its name and never by its value, and replica.logs is refused while a short secret is known to the redactor.

const bytes = (s: string) => new TextEncoder().encode(s);
const dek = () => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
const vmKeyPair = () =>
  crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const publicKeyBase64 = async (pair: CryptoKeyPair) =>
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();

const deliveryFor = async (name: string, value: string) => {
  const key = dek();
  const vm = await vmKeyPair();
  const binding = `svc/prod/${name}`;
  const secret = {
    name,
    version: 1,
    binding,
    sealed: await seal(key, bytes(value), versionAad(binding, 1)),
  };
  const bundle = await deliverToVm(await publicKeyBase64(vm), [secret], key);
  return { vm, bundle };
};

// A value no part of the refusal text can contain: the refusal names the secret, it never quotes its value.
const SHORT = "x9Q";

test("a secret shorter than the exact-match minimum is refused at delivery, by name, and nothing is sealed or written", async () => {
  const { vm, bundle } = await deliveryFor("API_TOKEN", SHORT);
  const host = fakeHost();
  const exit = await Effect.runPromiseExit(
    deliverSecrets("api-1", 10000, bundle, vm.privateKey).pipe(Effect.provide(host.layer)),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  const refusal = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(refusal).toMatchObject({ kind: "delivery-refused" });
  const text = JSON.stringify(refusal);
  expect(text).toContain("API_TOKEN");
  expect(text).not.toContain(SHORT);
  expect(host.files).toEqual([]);
  expect(host.vault.get("secrets")).toBeUndefined();
});

test("replica.logs is refused by the name of a short secret the redactor knows, and the refusal holds no value", async () => {
  // A sealed copy from before the rule: restore loads the short secret.
  const host = fakeHost(
    () => ({ exitCode: 0, output: "" }),
    {},
    {
      secrets: JSON.stringify({
        "api-1": { uid: 10000, secrets: [{ name: "API_TOKEN", version: 1, value: SHORT }] },
      }),
    },
  );
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      yield* restoreSecrets;
      const redactor = yield* Redactor;
      const names = yield* redactor.unredactable;
      const refusal = yield* Effect.flip(
        runQuery({ op: "replica.logs", replicaId: "api-1", limit: 10 }),
      );
      return { names, refusal };
    }).pipe(Effect.provide(host.layer)),
  );
  expect(result.names).toEqual(["API_TOKEN"]);
  expect(result.refusal).toMatchObject({ kind: "executor" });
  expect(result.refusal.cause).toContain("API_TOKEN");
  expect(JSON.stringify(result.refusal)).not.toContain(SHORT);
  // The refusal came before podman ran: no command was run for the read.
  expect(host.calls.some((args) => args[0] === "podman")).toBe(false);
});

test("replica.logs is served when no short secret is known", async () => {
  const host = fakeHost(() => ({ exitCode: 0, output: "" }));
  const result = await Effect.runPromise(
    runQuery({ op: "replica.logs", replicaId: "api-1", limit: 10 }).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(result).toMatchObject({ ok: true, op: "replica.logs" });
});
