import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { probeTpm, ROOT_DISK_CONFIRM } from "@/exec/luks";
import { DevProbeFallback, SEALED_DIR, SealVault } from "@/exec/seal";
import { type FakeReply, fakeHost } from "./support/fake-host";

// The TPM probe maps a systemd-creds answer to one choice. The answer is read from stdout only: systemd 259 writes a redirect
// notice to stderr ahead of its answer. Only the exit and answer pairs named in luks.ts count; a command that cannot run, or an
// answer nobody named, is a refusal and never reads as "no TPM".
const probeWith = (answer: FakeReply) =>
  Effect.runPromise(Effect.result(probeTpm).pipe(Effect.provide(fakeHost(() => answer).layer)));

// What systemd 259 prints on the spike VM: the notice on stderr, the answer first on stdout, then the detail lines.
const NOTICE =
  "The 'systemd-creds has-tpm2' command has been replaced by 'systemd-analyze has-tpm2'. Redirecting invocation.";
const DETAIL = "-firmware\n-driver\n+system\n-subsystem\n-libraries";

test("the probe reads yes (exit 0), no (exit 1), and partial (exit 27 with a notice after the word)", async () => {
  expect(await probeWith({ exitCode: 0, output: "yes\n" })).toMatchObject({
    _tag: "Success",
    success: "yes",
  });
  expect(await probeWith({ exitCode: 1, output: "no\n" })).toMatchObject({
    _tag: "Success",
    success: "no",
  });
  expect(
    await probeWith({ exitCode: 27, output: "partial\nRedirecting to the TPM notice" }),
  ).toMatchObject({ _tag: "Success", success: "partial" });
});

// systemd-creds has-tpm2 (systemd 255 man page, EXIT STATUS): "yes" exits zero; "no" and "partial" exit non-zero, as an OR of
// bits. The exact value is not fixed: this Ubuntu 24.04 VM (systemd 255, no TPM) answers "partial" with exit 19, and
// systemd 259 answers "partial" with exit 27. The word on stdout decides; the exit code only has to be non-zero, and not a
// shell failure (126 not executable, 127 not found, -1 could not start).
test("partial and no are read by their word with any non-zero exit (systemd 255 answers partial with 19, no with 7)", async () => {
  expect(await probeWith({ exitCode: 19, output: "partial\n-firmware\n-driver" })).toMatchObject({
    _tag: "Success",
    success: "partial",
  });
  expect(await probeWith({ exitCode: 7, output: "no\n" })).toMatchObject({
    _tag: "Success",
    success: "no",
  });
});

test("the answer on stdout counts when the notice comes first on stderr (the spike VM's real output)", async () => {
  expect(
    await probeWith({ exitCode: 0, output: `${NOTICE}\nyes`, stdout: "yes", stderr: NOTICE }),
  ).toMatchObject({ _tag: "Success", success: "yes" });
  expect(
    await probeWith({
      exitCode: 27,
      output: `${NOTICE}\npartial\n${DETAIL}`,
      stdout: `partial\n${DETAIL}`,
      stderr: NOTICE,
    }),
  ).toMatchObject({ _tag: "Success", success: "partial" });
});

test("a notice with no answer on stdout is a layout refusal, with cause and fix", async () => {
  for (const exitCode of [0, 1, 27]) {
    const outcome = await probeWith({ exitCode, output: NOTICE, stdout: "", stderr: NOTICE });
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag !== "Failure") continue;
    expect(outcome.failure).toMatchObject({ kind: "layout-unreadable" });
    expect(outcome.failure).toHaveProperty("cause");
    expect(outcome.failure).toHaveProperty("fix");
  }
});

test("a probe answer that is not a known one is a layout refusal with cause and fix", async () => {
  const unknown: ReadonlyArray<FakeReply> = [
    // A command that could not start (exit -1) never reads as a choice, even when its output says a known word.
    { exitCode: -1, output: "spawn failed" },
    { exitCode: -1, output: "no" },
    // yes needs exit 0; partial needs a non-zero exit that is not a shell failure.
    { exitCode: 1, output: "yes" },
    { exitCode: 0, output: "partial" },
    { exitCode: 2, output: "maybe" },
    { exitCode: 0, output: "" },
  ];
  for (const answer of unknown) {
    const outcome = await probeWith(answer);
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag !== "Failure") continue;
    expect(outcome.failure).toMatchObject({ kind: "layout-unreadable" });
    expect(outcome.failure).toHaveProperty("cause");
    expect(outcome.failure).toHaveProperty("fix");
  }
});

test("an exit code the answer rules out is a refusal: no and partial need a non-zero exit that is not a shell failure; yes needs zero", async () => {
  // "no" and "partial" need a non-zero exit (the systemd man page: an OR of bits, 1, 2, 4 and combinations, which differs by
  // systemd version). Exit 0 contradicts both words; 126 and 127 are the shell's "not executable" and "not found", not systemd's
  // answer. "yes" needs exit 0 (any other code contradicts it).
  const mismatched: ReadonlyArray<FakeReply> = [
    { exitCode: 0, output: "no" },
    { exitCode: 0, output: "partial" },
    { exitCode: 126, output: "no" },
    { exitCode: 127, output: "no" },
    { exitCode: 126, output: "partial" },
    { exitCode: 127, output: "partial" },
    { exitCode: 27, output: "yes" },
    { exitCode: 127, output: "yes" },
  ];
  for (const answer of mismatched) {
    const outcome = await probeWith(answer);
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag !== "Failure") continue;
    expect(outcome.failure).toMatchObject({ kind: "layout-unreadable" });
  }
});

// The dev fallback: with no record, a dev build chooses by the probe and writes the record it chose. Nothing else in the vault
// changes.
const devVault = (answer: FakeReply | ((args: ReadonlyArray<string>) => FakeReply)) =>
  fakeHost((args) => (typeof answer === "function" ? answer(args) : answer));

const devLayer = (host: ReturnType<typeof devVault>) =>
  Layer.provide(
    SealVault.layer,
    Layer.mergeAll(host.layer, Layer.succeed(DevProbeFallback, ROOT_DISK_CONFIRM)),
  );

const RECORD = "/var/lib/scalia-exec/vault.json";

test("dev fallback: a usable TPM with no record writes the tpm2 record, then seals to the TPM", async () => {
  const host = devVault({ exitCode: 0, output: "yes" });
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("secrets", "payload");
    }).pipe(Effect.provide(devLayer(host))),
  );
  expect(host.calls[0]).toEqual(["systemd-creds", "has-tpm2"]);
  expect(host.files).toContainEqual([RECORD, '{"option":"tpm2"}']);
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(true);
});

test("dev fallback: no or partial TPM with no record writes the file record, then the 0400 copy on the root disk", async () => {
  for (const answer of [
    { exitCode: 1, output: "no" },
    { exitCode: 27, output: "partial\nRedirecting" },
  ]) {
    const host = devVault((args) =>
      args[1] === "has-tpm2" ? answer : { exitCode: 0, output: "" },
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const vault = yield* SealVault;
        yield* vault.seal("secrets", "payload");
      }).pipe(Effect.provide(devLayer(host))),
    );
    expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
    // The record is written before the copy: no copy exists without a record.
    expect(host.files).toEqual([
      [RECORD, '{"option":"file"}'],
      [`${SEALED_DIR}/secrets.sealed.tmp`, "payload"],
    ]);
    expect(host.modes.get(`${SEALED_DIR}/secrets.sealed.tmp`)).toBe(0o400);
  }
});

test("dev fallback: without the confirm word the dev build chooses nothing, and records nothing", async () => {
  const host = devVault({ exitCode: 0, output: "yes" });
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.flip(vault.seal("secrets", "payload"));
    }).pipe(
      Effect.provide(
        Layer.provide(
          SealVault.layer,
          Layer.mergeAll(host.layer, Layer.succeed(DevProbeFallback, undefined)),
        ),
      ),
    ),
  );
  expect(outcome).toMatchObject({ kind: "record-missing" });
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([]);
});

test("dev fallback: a probe that cannot run is a refusal, and nothing is written to the root disk", async () => {
  const host = devVault({ exitCode: -1, output: "spawn failed" });
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.flip(vault.seal("secrets", "payload"));
    }).pipe(Effect.provide(devLayer(host))),
  );
  expect(outcome).toMatchObject({ kind: "layout-unreadable" });
  expect(outcome).toHaveProperty("fix");
  expect(host.files).toEqual([]);
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
});

test("production: with no record the vault refuses and runs no probe, even when a TPM is usable", async () => {
  const host = devVault({ exitCode: 0, output: "yes" });
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.flip(vault.seal("secrets", "payload"));
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(outcome).toMatchObject({ kind: "record-missing" });
  expect(outcome.fix).toContain("vault.provision");
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([]);
});
