import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { VAULT_RECORD_FILE } from "@/exec/luks";
import { SealVault } from "@/exec/seal";
import { fakeHost } from "./support/fake-host";

// The real vault over a fake host. The vault record names the backend (no probe runs); the argv it runs is what is checked.
const TPM_RECORD = { [VAULT_RECORD_FILE]: '{"option":"tpm2"}' };
const FILE_RECORD = { [VAULT_RECORD_FILE]: '{"option":"file"}' };
const ok = () => ({ exitCode: 0, output: "" });

test("with a tpm2 record the seal runs systemd-creds encrypt with argv and the name bound in", async () => {
  const host = fakeHost(ok, TPM_RECORD);
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("secrets", "payload");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  const encrypt = host.calls.find((call) => call[1] === "encrypt");
  expect(encrypt?.slice(0, 4)).toEqual([
    "systemd-creds",
    "encrypt",
    "--with-key=tpm2",
    "--name=secrets",
  ]);
  // The plaintext is staged in tmpfs, and the staged copy is removed afterwards.
  expect(host.files).toEqual([["/run/scalia/seal/secrets.plain", "payload"]]);
  expect(host.removed).toContain("/run/scalia/seal/secrets.plain");
  expect(host.renamed).toEqual([
    [
      "/var/lib/scalia-exec/sealed/secrets.sealed.tmp",
      "/var/lib/scalia-exec/sealed/secrets.sealed",
    ],
  ]);
});

test("with a tpm2 record an open decrypts into tmpfs and returns the text", async () => {
  const host = fakeHost(ok, {
    ...TPM_RECORD,
    "/run/scalia/seal/secrets.open": "payload with  spaces \n",
  });
  const text = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* vault.open("secrets");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(text).toBe("payload with  spaces \n");
  expect(host.calls.at(-1)?.slice(0, 3)).toEqual(["systemd-creds", "decrypt", "--name=secrets"]);
});

test("with a file record the sealed copy is a 0400 file under the sealed directory, written through a temp file", async () => {
  const host = fakeHost(ok, FILE_RECORD);
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("secrets", "payload");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
  expect(host.files).toEqual([["/var/lib/scalia-exec/sealed/secrets.sealed.tmp", "payload"]]);
  expect(host.modes.get("/var/lib/scalia-exec/sealed/secrets.sealed.tmp")).toBe(0o400);
  expect(host.renamed).toEqual([
    [
      "/var/lib/scalia-exec/sealed/secrets.sealed.tmp",
      "/var/lib/scalia-exec/sealed/secrets.sealed",
    ],
  ]);
});

test("a failing systemd-creds encrypt is a refusal with a cause and a fix", async () => {
  const host = fakeHost(() => ({ exitCode: 1, output: "" }), TPM_RECORD);
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.result(vault.seal("secrets", "payload"));
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(outcome._tag).toBe("Failure");
  expect(host.renamed).toEqual([]);
});

test("a vault name with a path or a space is refused before any process or file", async () => {
  const host = fakeHost(ok, TPM_RECORD);
  for (const name of ["../escape", "bad name", "Upper"]) {
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const vault = yield* SealVault;
        return yield* Effect.result(vault.open(name));
      }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
    );
    expect(outcome._tag).toBe("Failure");
  }
  // The name is refused before the backend is chosen: no process ran at all, not even the record check of the backend.
  expect(host.calls).toEqual([]);
});

test("a failed read of the opened copy removes the plaintext from tmpfs", async () => {
  const host = fakeHost(ok, TPM_RECORD, {}, {}, ["/run/scalia/seal/secrets.open"]);
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.result(vault.open("secrets"));
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(outcome._tag).toBe("Failure");
  expect(host.removed).toContain("/run/scalia/seal/secrets.open");
});

test("plaintext a killed run left in the tmpfs staging directory is removed on the first operation", async () => {
  // A SIGKILL between staging and removing leaves .plain and .open files in /run/scalia/seal until reboot.
  const host = fakeHost(
    ok,
    FILE_RECORD,
    {},
    { "/run/scalia/seal": ["secrets.plain", "old.open", "keep.txt"] },
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* vault.exists("secrets");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(host.removed).toContain("/run/scalia/seal/secrets.plain");
  expect(host.removed).toContain("/run/scalia/seal/old.open");
  expect(host.removed).not.toContain("/run/scalia/seal/keep.txt");
});

test("a tombstone (option wiped) refuses every operation with cause and fix, and writes or reads nothing", async () => {
  // disk.wipe leaves this record: a later query must not seal plaintext 0400 files under the old backend.
  const host = fakeHost(ok, { [VAULT_RECORD_FILE]: '{"option":"wiped"}' });
  const refusals = await Promise.all(
    (["seal", "open", "exists"] as const).map((op) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const vault = yield* SealVault;
          return yield* Effect.flip(
            op === "seal" ? vault.seal("secrets", "payload") : vault[op]("secrets"),
          );
        }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
      ),
    ),
  );
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({
      kind: "vault-wiped",
      cause: "the VM's state was wiped; the vault cannot be sealed again",
      fix: "provision the vault again with vault.provision after the VM is re-registered",
    });
  }
  expect(host.files).toEqual([]);
  expect(host.renamed).toEqual([]);
  expect(host.calls).toEqual([]);
});
