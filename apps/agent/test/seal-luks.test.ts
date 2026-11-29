import { expect, test } from "bun:test";
import { AgentOperation, type VaultProvisionOperation } from "@scalia/contracts";
import { Effect, Layer, Schema } from "effect";
import {
  PASSPHRASE_FILE,
  provisionStateVolume,
  provisionVault,
  ROOT_DISK_CONFIRM,
  STATE_VOLUME_FILE,
  TPM_KEY_FILE,
  VAULT_RECORD_FILE,
} from "@/exec/luks";
import { SEALED_DIR, type SealRefusal, SealVault, type Vault } from "@/exec/seal";
import { fakeHost, mountAnswer } from "./support/fake-host";

const LOOP = "/dev/loop7";
const VOLUME_SOURCE = "/dev/mapper/scalia-state";
const FINDMNT = ["findmnt", "-n", "-o", "SOURCE", "--mountpoint", SEALED_DIR];

// Provisioning answers: losetup prints the loop device it attached, and losetup -j lists the loop devices of the volume file
// (the detach looks them up there); the TPM probe answers as the spike VM's systemd did (yes: exit 0; no: exit 1; partial:
// exit 27, with the answer first on stdout and the notice on stderr); every other command succeeds.
const PROBE_ANSWERS = {
  yes: { exitCode: 0, output: "yes", stdout: "yes", stderr: "" },
  no: { exitCode: 1, output: "no", stdout: "no", stderr: "" },
  partial: {
    exitCode: 27,
    output: "partial\nRedirecting to the TPM notice",
    stdout: "partial\n-firmware",
    stderr: "Redirecting to the TPM notice",
  },
} as const;
const probedAs = (probe: keyof typeof PROBE_ANSWERS) => (args: ReadonlyArray<string>) =>
  args[0] === "losetup" && args[1] === "--find"
    ? { exitCode: 0, output: LOOP }
    : args[0] === "losetup" && args[1] === "-j"
      ? { exitCode: 0, output: LOOP }
      : args[0] === "systemd-creds" && args[1] === "has-tpm2"
        ? PROBE_ANSWERS[probe]
        : { exitCode: 0, output: "" };
const provisionAnswer = probedAs("yes");

// The key is generated inside the provisioning; the test reads it back from the file it was written to.
const writtenKey = (host: ReturnType<typeof fakeHost>, file: string) => {
  const entry = host.files.find(([path]) => path === file);
  if (entry === undefined) throw new Error(`no key was written to ${file}`);
  return entry[1];
};

test("with no TPM the LUKS volume is keyed by a 0400 passphrase file, and the record says so", async () => {
  const host = fakeHost(provisionAnswer);
  const record = await Effect.runPromise(
    provisionStateVolume(false).pipe(Effect.provide(host.layer)),
  );
  expect(record).toEqual({ option: "luks", key: "passphrase" });
  expect(host.calls.some((call) => call[0] === "systemd-creds" && call[1] === "encrypt")).toBe(
    false,
  );
  expect(host.modes.get(PASSPHRASE_FILE)).toBe(0o400);
  expect(host.calls).toContainEqual([
    "cryptsetup",
    "luksFormat",
    "--batch-mode",
    "--type",
    "luks2",
    "--pbkdf",
    "argon2id",
    "--pbkdf-memory",
    "65536",
    "--iter-time",
    "500",
    "--key-file",
    PASSPHRASE_FILE,
    LOOP,
  ]);
  // The volume is closed and the loop device released before provisioning returns.
  expect(host.calls).toContainEqual(["cryptsetup", "close", "scalia-state"]);
  expect(host.calls).toContainEqual(["losetup", "--detach", LOOP]);
  const recorded = host.files.find(([path]) => path === VAULT_RECORD_FILE);
  expect(recorded?.[1]).toBe('{"option":"luks","key":"passphrase"}');
});

test("with a TPM the volume key is sealed by systemd-creds from a 0600 tmpfs stage, the stage is removed after luksFormat, and the passphrase file is never written", async () => {
  const host = fakeHost(provisionAnswer);
  const record = await Effect.runPromise(
    provisionStateVolume(true).pipe(Effect.provide(host.layer)),
  );
  expect(record).toEqual({ option: "luks", key: "tpm2" });
  const seal = host.calls.find((call) => call[1] === "encrypt");
  expect(seal?.slice(0, 4)).toEqual([
    "systemd-creds",
    "encrypt",
    "--with-key=tpm2",
    "--name=scalia-state",
  ]);
  expect(seal?.at(-1)).toBe(TPM_KEY_FILE);
  expect(host.files.some(([path]) => path === PASSPHRASE_FILE)).toBe(false);
  // The stage holds the plain key only as 0600, and it is removed after the format, so it does not outlive provisioning.
  expect(host.modes.get("/run/scalia/luks/state.key")).toBe(0o600);
  expect(host.removed).toContain("/run/scalia/luks/state.key");
  const format = host.timeline.findIndex((entry) => entry.startsWith("run cryptsetup luksFormat "));
  // The last removal is the one after the format: an earlier one clears a stage a killed run left behind.
  const removal = host.timeline.lastIndexOf("remove /run/scalia/luks/state.key");
  expect(format).toBeGreaterThan(-1);
  expect(removal).toBeGreaterThan(format);
});

test("the volume key never appears in an argv, in the output the tests can see, or in a refusal", async () => {
  for (const tpm of [false, true]) {
    const keyFile = tpm ? "/run/scalia/luks/state.key" : PASSPHRASE_FILE;
    const host = fakeHost(provisionAnswer);
    await Effect.runPromise(provisionStateVolume(tpm).pipe(Effect.provide(host.layer)));
    const key = writtenKey(host, keyFile);
    expect(key.length).toBeGreaterThan(20);
    for (const argv of host.calls) {
      expect(argv.some((arg) => arg.includes(key))).toBe(false);
    }
    expect(host.calls.flat()).toContain(keyFile);
    // Each command fails in turn, with output of its own. The refusal carries that output, and must not carry the key.
    for (const command of new Set(host.calls.map(([name]) => name))) {
      const failing = fakeHost((args) =>
        args[0] === command ? { exitCode: 1, output: `${command} refused` } : provisionAnswer(args),
      );
      const refusal = await Effect.runPromise(
        provisionStateVolume(tpm).pipe(Effect.provide(failing.layer), Effect.flip),
      );
      expect(refusal).toHaveProperty("cause");
      expect(refusal).toHaveProperty("fix");
      expect(JSON.stringify(refusal)).toContain(`${command} refused`);
      expect(JSON.stringify(refusal)).not.toContain(writtenKey(failing, keyFile));
    }
  }
});

// Bug vault-failed-provision-leftover: a provisioning that failed after the volume file was made left it (and its key) behind
// with no record, so every retry was refused (volume-exists) and the VM never registered. The volume never held a sealed copy
// (the record is written last), so a failed run removes what it made, after the loop device is released.
test("a provisioning that fails after making the volume removes the volume and key files, so the retry starts clean", async () => {
  for (const tpm of [false, true]) {
    const host = fakeHost((args) =>
      args[0] === "mkfs.ext4" ? { exitCode: 1, output: "no such node" } : provisionAnswer(args),
    );
    const refusal = await Effect.runPromise(
      provisionStateVolume(tpm).pipe(Effect.provide(host.layer), Effect.flip),
    );
    expect(JSON.stringify(refusal)).toContain("no such node");
    const keyFile = tpm ? TPM_KEY_FILE : PASSPHRASE_FILE;
    expect(host.removed).toContain(STATE_VOLUME_FILE);
    expect(host.removed).toContain(keyFile);
    const detachAt = host.timeline.findIndex((entry) => entry.includes("losetup --detach"));
    expect(detachAt).toBeGreaterThan(-1);
    expect(host.timeline.indexOf(`remove ${STATE_VOLUME_FILE}`)).toBeGreaterThan(detachAt);
  }
});

// Bug vault-volume-closed-after-provision: the boot unit that opens the volume ran before the volume existed (skipped), and
// nothing opened it after provisioning, so a fresh host refused every seal until a reboot. Provisioning starts the opener once
// the record is written.
test("a fresh provisioning starts the unit that opens the volume, after the record is written", async () => {
  for (const tpm of [false, true]) {
    const host = fakeHost(provisionAnswer);
    await Effect.runPromise(provisionStateVolume(tpm).pipe(Effect.provide(host.layer)));
    const start = "run systemctl start scalia-state-luks.service";
    expect(host.timeline).toContain(start);
    expect(host.timeline.indexOf(start)).toBeGreaterThan(
      host.timeline.findIndex((entry) => entry.includes(VAULT_RECORD_FILE)),
    );
  }
});

test("provisioning refuses to touch an existing volume", async () => {
  const host = fakeHost(provisionAnswer, { [STATE_VOLUME_FILE]: "" });
  const error = await Effect.runPromise(
    provisionStateVolume(false).pipe(
      Effect.provide(host.layer),
      Effect.catch((refusal) => Effect.succeed(refusal)),
    ),
  );
  expect(error).toMatchObject({ kind: "volume-exists" });
  expect(error).toHaveProperty("cause");
  expect(error).toHaveProperty("fix");
  expect(host.calls).toEqual([]);
});

// vault.provision: the operator's one choice, written as the record. A record that exists is never replaced.
const provisionRefusal = (host: ReturnType<typeof fakeHost>, op: VaultProvisionOperation) =>
  Effect.runPromise(
    provisionVault(op).pipe(
      Effect.provide(host.layer),
      Effect.catch((refusal) => Effect.succeed(refusal)),
    ),
  );

test("vault.provision with option file on a usable TPM writes the file record, and runs only the probe", async () => {
  const host = fakeHost(provisionAnswer);
  const record = await Effect.runPromise(
    provisionVault({ op: "vault.provision", option: "file", confirm: ROOT_DISK_CONFIRM }).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(record).toEqual({ option: "file" });
  expect(host.calls).toEqual([["systemd-creds", "has-tpm2"]]);
  expect(host.files).toEqual([[VAULT_RECORD_FILE, '{"option":"file"}']]);
  expect(host.modes.get(VAULT_RECORD_FILE)).toBe(0o600);
});

test("vault.provision with option tpm2 writes the tpm2 record when the probe says yes, and writes nothing when it does not", async () => {
  const yes = fakeHost(provisionAnswer);
  const record = await Effect.runPromise(
    provisionVault({ op: "vault.provision", option: "tpm2" }).pipe(Effect.provide(yes.layer)),
  );
  expect(record).toEqual({ option: "tpm2" });
  expect(yes.files).toEqual([[VAULT_RECORD_FILE, '{"option":"tpm2"}']]);
  expect(yes.calls.some((call) => call[0] === "cryptsetup")).toBe(false);

  for (const probe of ["no", "partial"] as const) {
    const host = fakeHost(probedAs(probe));
    const refusal = await provisionRefusal(host, { op: "vault.provision", option: "tpm2" });
    expect(refusal).toMatchObject({ kind: "tpm-unavailable" });
    expect(refusal).toHaveProperty("fix");
    expect(host.files).toEqual([]);
  }
});

test("vault.provision with option luks keys the volume to the TPM on a usable TPM, and is refused without one (no passphrase is chosen for it)", async () => {
  const withTpm = fakeHost(probedAs("yes"));
  expect(
    await Effect.runPromise(
      provisionVault({ op: "vault.provision", option: "luks" }).pipe(Effect.provide(withTpm.layer)),
    ),
  ).toEqual({ option: "luks", key: "tpm2" });
  for (const probe of ["no", "partial"] as const) {
    const withoutTpm = fakeHost(probedAs(probe));
    const refusal = await provisionRefusal(withoutTpm, { op: "vault.provision", option: "luks" });
    expect(refusal).toMatchObject({ kind: "tpm-unavailable" });
    expect(refusal).toHaveProperty("cause");
    expect(JSON.stringify(refusal)).toContain("option file");
    // No key is made and no volume is formatted: the passphrase is not chosen silently.
    expect(withoutTpm.files).toEqual([]);
    expect(withoutTpm.calls.some((call) => call[0] === "cryptsetup")).toBe(false);
  }
});

test("vault.provision with option file on a host with no usable TPM keys the volume by a 0400 passphrase file", async () => {
  for (const probe of ["no", "partial"] as const) {
    const host = fakeHost(probedAs(probe));
    const record = await Effect.runPromise(
      provisionVault({ op: "vault.provision", option: "file", confirm: ROOT_DISK_CONFIRM }).pipe(
        Effect.provide(host.layer),
      ),
    );
    expect(record).toEqual({ option: "luks", key: "passphrase" });
    expect(host.modes.get(PASSPHRASE_FILE)).toBe(0o400);
    expect(host.calls).toContainEqual([
      "cryptsetup",
      "luksFormat",
      "--batch-mode",
      "--type",
      "luks2",
      "--pbkdf",
      "argon2id",
      "--pbkdf-memory",
      "65536",
      "--iter-time",
      "500",
      "--key-file",
      PASSPHRASE_FILE,
      LOOP,
    ]);
  }
});

test("a loop device attached by losetup but not printed in a usable form is still detached", async () => {
  // losetup --find answers with no loop device, so the format is refused; the loop the volume file has is found by losetup -j.
  const host = fakeHost((args) =>
    args[0] === "losetup" && args[1] === "--find"
      ? { exitCode: 0, output: "no device here" }
      : args[0] === "losetup" && args[1] === "-j"
        ? { exitCode: 0, output: LOOP }
        : { exitCode: 0, output: "" },
  );
  const refusal = await Effect.runPromise(
    provisionStateVolume(false).pipe(Effect.provide(host.layer), Effect.flip),
  );
  expect(refusal).toMatchObject({ kind: "volume-failed" });
  expect(refusal).toHaveProperty("fix");
  expect(host.calls).toContainEqual(["losetup", "--detach", LOOP]);
  expect(host.calls.some((call) => call[1] === "luksFormat")).toBe(false);
});

test("vault.provision refuses a record that names another backend, and runs no command", async () => {
  // Old expectation: a file record refused the file option too. The same option is now answered with the record (next test).
  const existing = fakeHost(provisionAnswer, { [VAULT_RECORD_FILE]: '{"option":"file"}' });
  for (const op of [
    { op: "vault.provision", option: "luks" },
    { op: "vault.provision", option: "tpm2" },
  ] as const) {
    const refusal = await provisionRefusal(existing, op);
    expect(refusal).toMatchObject({ kind: "record-exists" });
    expect(refusal).toHaveProperty("fix");
  }
  expect(existing.calls).toEqual([]);
  expect(existing.files).toEqual([]);
});

test("vault.provision with the option the record already names is answered with the record, as success, and runs no command", async () => {
  const cases = [
    {
      record: '{"option":"file"}',
      op: { op: "vault.provision", option: "file", confirm: ROOT_DISK_CONFIRM },
      expected: { option: "file" },
    },
    {
      record: '{"option":"luks","key":"passphrase"}',
      op: { op: "vault.provision", option: "file", confirm: ROOT_DISK_CONFIRM },
      expected: { option: "luks", key: "passphrase" },
    },
    {
      record: '{"option":"luks","key":"tpm2"}',
      op: { op: "vault.provision", option: "luks" },
      expected: { option: "luks", key: "tpm2" },
    },
    {
      record: '{"option":"tpm2"}',
      op: { op: "vault.provision", option: "tpm2" },
      expected: { option: "tpm2" },
    },
  ] as const;
  for (const { record, op, expected } of cases) {
    const host = fakeHost(provisionAnswer, { [VAULT_RECORD_FILE]: record });
    const answered = await Effect.runPromise(provisionVault(op).pipe(Effect.provide(host.layer)));
    expect(answered).toEqual(expected);
    expect(host.calls).toEqual([]);
    expect(host.files).toEqual([]);
  }
});

test("the file option needs its confirm word: without it the operation does not decode", () => {
  const decode = (raw: unknown) => Schema.decodeUnknownOption(AgentOperation)(raw);
  expect(decode({ op: "vault.provision", option: "file" })._tag).toBe("None");
  expect(
    decode({ op: "vault.provision", option: "file", confirm: "root-disk-file-vault" })._tag,
  ).toBe("Some");
  expect(decode({ op: "vault.provision", option: "luks" })._tag).toBe("Some");
});

test("a vault.provision that would create a volume beside a tpm2 or file record is refused, and writes nothing", async () => {
  const host = fakeHost(provisionAnswer, { [STATE_VOLUME_FILE]: "" });
  const refusal = await provisionRefusal(host, {
    op: "vault.provision",
    option: "file",
    confirm: "root-disk-file-vault",
  });
  expect(refusal).toMatchObject({ kind: "volume-exists" });
  expect(host.files).toEqual([]);
});

const recordedLuks = { [VAULT_RECORD_FILE]: '{"option":"luks","key":"passphrase"}' };
const ok = () => ({ exitCode: 0, output: "" });
const mounted = mountAnswer(VOLUME_SOURCE, ok);
const unmounted = mountAnswer(undefined, ok);

// Runs one operation on the vault over the host and hands back the refusal it ends with (flip: the error becomes the value).
const refusedBy = <A>(
  host: ReturnType<typeof fakeHost>,
  body: (vault: Vault) => Effect.Effect<A, SealRefusal>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* Effect.flip(body(vault));
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );

test("with the LUKS record and the volume mounted from the volume, a seal lands as a 0400 file inside the sealed directory", async () => {
  const host = fakeHost(mounted, { ...recordedLuks, [STATE_VOLUME_FILE]: "" });
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("secrets", "payload");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(host.calls).toContainEqual(FINDMNT);
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
  expect(host.files).toEqual([[`${SEALED_DIR}/secrets.sealed.tmp`, "payload"]]);
  expect(host.modes.get(`${SEALED_DIR}/secrets.sealed.tmp`)).toBe(0o400);
});

test("with the LUKS record and the volume not mounted, seal, open and exists are refused with cause and fix and touch nothing", async () => {
  const host = fakeHost(unmounted, { ...recordedLuks, [STATE_VOLUME_FILE]: "" });
  const refusals = [
    await refusedBy(host, (vault) => vault.seal("secrets", "payload")),
    await refusedBy(host, (vault) => vault.open("secrets")),
    await refusedBy(host, (vault) => vault.exists("secrets")),
  ];
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({ kind: "volume-missing" });
    expect(refusal).toHaveProperty("cause");
    expect(refusal).toHaveProperty("fix");
    expect(refusal.cause).toContain(SEALED_DIR);
    expect(refusal.fix).toContain("scalia-state-luks.service");
  }
  expect(host.files).toEqual([]);
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
});

test("a sealed directory mounted from another device is not the state volume, and is refused", async () => {
  const host = fakeHost(mountAnswer("tmpfs", ok), { ...recordedLuks, [STATE_VOLUME_FILE]: "" });
  const refusal = await refusedBy(host, (vault) => vault.seal("secrets", "payload"));
  expect(refusal).toMatchObject({ kind: "volume-missing" });
  expect(refusal.cause).toContain("tmpfs");
  expect(refusal.cause).toContain(VOLUME_SOURCE);
  expect(refusal.fix).toContain("scalia-state-luks.service");
  expect(host.files).toEqual([]);
});

// Bug vault-mount-namespace: inside the unit's mount namespace findmnt lists the volume's mount twice. Both lines are the
// state volume, so the seal lands in it.
test("the volume listed twice by findmnt, as inside a service mount namespace, is the state volume", async () => {
  const host = fakeHost(mountAnswer(`${VOLUME_SOURCE}\n${VOLUME_SOURCE}`, ok), {
    ...recordedLuks,
    [STATE_VOLUME_FILE]: "",
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("secrets", "payload");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(host.files).toEqual([[`${SEALED_DIR}/secrets.sealed.tmp`, "payload"]]);
});

test("the volume with another filesystem stacked on it is refused: the writes would land in the top one", async () => {
  const host = fakeHost(mountAnswer(`${VOLUME_SOURCE}\ntmpfs`, ok), {
    ...recordedLuks,
    [STATE_VOLUME_FILE]: "",
  });
  const refusal = await refusedBy(host, (vault) => vault.seal("secrets", "payload"));
  expect(refusal).toMatchObject({ kind: "volume-missing" });
  expect(refusal.cause).toContain("tmpfs");
  expect(host.files).toEqual([]);
});

test("a findmnt that cannot be run is a layout refusal, never read as an unmounted volume", async () => {
  const host = fakeHost(
    (args) => (args[0] === "findmnt" ? { exitCode: -1, output: "spawn failed" } : ok()),
    { ...recordedLuks, [STATE_VOLUME_FILE]: "" },
  );
  const refusal = await refusedBy(host, (vault) => vault.exists("secrets"));
  expect(refusal).toMatchObject({ kind: "layout-unreadable" });
  expect(refusal.cause).toContain(SEALED_DIR);
  expect(refusal).toHaveProperty("fix");
});

test("a luks record with no volume file is refused on every use, and nothing lands on the root disk", async () => {
  const host = fakeHost(mounted, recordedLuks);
  const refusals = [
    await refusedBy(host, (vault) => vault.seal("secrets", "payload")),
    await refusedBy(host, (vault) => vault.open("secrets")),
    await refusedBy(host, (vault) => vault.exists("secrets")),
  ];
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({ kind: "volume-missing" });
    expect(refusal.cause).toContain(STATE_VOLUME_FILE);
    expect(refusal).toHaveProperty("fix");
  }
  expect(host.files).toEqual([]);
  expect(host.renamed).toEqual([]);
});

test("a state volume with no record is refused on every use, and nothing lands on the root disk", async () => {
  // The provisioning stopped after the volume file was made and before the record was written.
  const host = fakeHost(mounted, { [STATE_VOLUME_FILE]: "" });
  const refusals = [
    await refusedBy(host, (vault) => vault.seal("secrets", "payload")),
    await refusedBy(host, (vault) => vault.open("secrets")),
    await refusedBy(host, (vault) => vault.exists("secrets")),
  ];
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({ kind: "record-invalid" });
    expect(refusal.cause).toContain(STATE_VOLUME_FILE);
    expect(refusal.fix).toContain("vault.json");
  }
  expect(host.files).toEqual([]);
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
});

test("a tpm2 or file record with a volume file beside it is refused: the record and the volume contradict", async () => {
  for (const option of ["tpm2", "file"]) {
    const host = fakeHost(mounted, {
      [VAULT_RECORD_FILE]: `{"option":"${option}"}`,
      [STATE_VOLUME_FILE]: "",
    });
    const refusal = await refusedBy(host, (vault) => vault.seal("secrets", "payload"));
    expect(refusal).toMatchObject({ kind: "record-invalid" });
    expect(refusal.cause).toContain(option);
    expect(host.files).toEqual([]);
  }
});

test("with no record the vault is refused whatever the TPM is, and nothing is written", async () => {
  const host = fakeHost(ok, {});
  const refusal = await refusedBy(host, (vault) => vault.seal("secrets", "payload"));
  expect(refusal).toMatchObject({ kind: "record-missing" });
  expect(refusal).toHaveProperty("fix");
  // Not even a probe runs: an absent record is never read as a choice of backend (the dev probe is seal-probe.test.ts).
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([]);
});

test("a mount that disappears after the write overwrites the copy, removes it, and refuses", async () => {
  // The first findmnt (the operation's check) and the second (the check before the write) see the volume; the third (after
  // the write) does not: the copy landed on the root disk. Old expectation: two findmnts, a copy removed without an overwrite.
  let findmnts = 0;
  const host = fakeHost(
    (args) => {
      if (args[0] !== "findmnt") return ok();
      findmnts += 1;
      return findmnts <= 2 ? { exitCode: 0, output: VOLUME_SOURCE } : { exitCode: 1, output: "" };
    },
    { ...recordedLuks, [STATE_VOLUME_FILE]: "" },
  );
  const refusal = await refusedBy(host, (vault) => vault.seal("secrets", "payload"));
  expect(refusal).toMatchObject({ kind: "volume-missing" });
  expect(refusal.fix).toContain("scalia-state-luks.service");
  expect(findmnts).toBe(3);
  expect(host.files).toEqual([[`${SEALED_DIR}/secrets.sealed.tmp`, "payload"]]);
  // The copy is overwritten with zeros of its length before it is removed, and nothing is renamed into place.
  expect(host.overwritten).toEqual([[`${SEALED_DIR}/secrets.sealed.tmp`, new Uint8Array(7)]]);
  expect(host.timeline.indexOf(`write ${SEALED_DIR}/secrets.sealed.tmp`)).toBeLessThan(
    host.timeline.indexOf(`remove ${SEALED_DIR}/secrets.sealed.tmp`),
  );
  expect(host.removed).toContain(`${SEALED_DIR}/secrets.sealed.tmp`);
  expect(host.renamed).toEqual([]);
});

test("a record or a volume file that cannot be checked is a refusal, never read as absent", async () => {
  for (const unreadablePath of [VAULT_RECORD_FILE, STATE_VOLUME_FILE]) {
    const host = fakeHost(mounted, {}, {}, {}, [unreadablePath]);
    const refusals = [
      await refusedBy(host, (vault) => vault.seal("secrets", "payload")),
      await refusedBy(host, (vault) => vault.open("secrets")),
      await refusedBy(host, (vault) => vault.exists("secrets")),
    ];
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({ kind: "layout-unreadable" });
      expect(refusal.cause).toContain(unreadablePath);
      expect(refusal).toHaveProperty("fix");
    }
    expect(host.files).toEqual([]);
    expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
  }
});

test("a record written after the vault was built takes effect at the next operation", async () => {
  // Before the record exists the vault refuses. Once the LUKS record and its volume are written, the next operation uses the
  // volume.
  const readable: Record<string, string> = {};
  const host = fakeHost(mounted, readable);
  const first = await refusedBy(host, (vault) => vault.seal("first", "one"));
  expect(first).toMatchObject({ kind: "record-missing" });
  readable[VAULT_RECORD_FILE] = '{"option":"luks","key":"passphrase"}';
  readable[STATE_VOLUME_FILE] = "";
  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      yield* vault.seal("second", "two");
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(host.calls.some((call) => call[1] === "encrypt")).toBe(false);
  expect(host.calls).toContainEqual(FINDMNT);
  expect(host.files).toEqual([[`${SEALED_DIR}/second.sealed.tmp`, "two"]]);
  expect(host.modes.get(`${SEALED_DIR}/second.sealed.tmp`)).toBe(0o400);
});

test("a vault record that does not decode is refused on use, not read as a guess", async () => {
  const host = fakeHost(mounted, { [VAULT_RECORD_FILE]: "not json" });
  const refusal = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* SealVault;
      return yield* vault
        .seal("secrets", "payload")
        .pipe(Effect.catch((error) => Effect.succeed(error)));
    }).pipe(Effect.provide(Layer.provide(SealVault.layer, host.layer))),
  );
  expect(refusal).toMatchObject({ kind: "record-invalid" });
  expect(host.files).toEqual([]);
});

test("vault.provision replaces a tombstone (option wiped), and still refuses any other existing record", async () => {
  const host = fakeHost(probedAs("yes"), { [VAULT_RECORD_FILE]: '{"option":"wiped"}' });
  const record = await Effect.runPromise(
    provisionVault({ op: "vault.provision", option: "file", confirm: ROOT_DISK_CONFIRM }).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(record).toEqual({ option: "file" });
  expect(host.files).toContainEqual([VAULT_RECORD_FILE, '{"option":"file"}']);

  // Old expectation: a tpm2 request on a tpm2 record was refused. The same option is now answered with the record; the
  // refusal is for another option.
  const kept = fakeHost(probedAs("yes"), { [VAULT_RECORD_FILE]: '{"option":"tpm2"}' });
  const refusal = await provisionRefusal(kept, { op: "vault.provision", option: "luks" });
  expect(refusal).toMatchObject({ kind: "record-exists" });
  expect(kept.files).toEqual([]);
});

test("vault.provision with option none records no vault: no probe, no volume file, and every vault use is refused", async () => {
  const host = fakeHost(provisionAnswer);
  const record = await Effect.runPromise(
    provisionVault({ op: "vault.provision", option: "none" }).pipe(Effect.provide(host.layer)),
  );
  expect(record).toEqual({ option: "none" });
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([[VAULT_RECORD_FILE, '{"option":"none"}']]);

  const vaulted = fakeHost(ok, { [VAULT_RECORD_FILE]: '{"option":"none"}' });
  const refusals = [
    await refusedBy(vaulted, (vault) => vault.seal("secrets", "payload")),
    await refusedBy(vaulted, (vault) => vault.open("secrets")),
    await refusedBy(vaulted, (vault) => vault.exists("secrets")),
  ];
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({
      kind: "vault-none",
      cause: "this VM was provisioned without a vault",
      fix: "provision the vault with vault.provision option luks, tpm2 or file, after the VM is re-registered",
    });
  }
  expect(vaulted.files).toEqual([]);
  expect(vaulted.calls).toEqual([]);
});

test("vault.provision replaces a none record with a backend, and refuses a none request over a backend", async () => {
  const replaced = fakeHost(probedAs("yes"), { [VAULT_RECORD_FILE]: '{"option":"none"}' });
  const record = await Effect.runPromise(
    provisionVault({ op: "vault.provision", option: "tpm2" }).pipe(Effect.provide(replaced.layer)),
  );
  expect(record).toEqual({ option: "tpm2" });

  const kept = fakeHost(probedAs("yes"), { [VAULT_RECORD_FILE]: '{"option":"tpm2"}' });
  const refusal = await provisionRefusal(kept, { op: "vault.provision", option: "none" });
  expect(refusal).toMatchObject({ kind: "record-exists" });
  expect(kept.files).toEqual([]);
});

// Bug state-mapper-shared-kernel: the volume's device-mapper name was the fixed "scalia-state", and the device-mapper namespace
// belongs to the kernel. Two VMs on one kernel (OrbStack, LXD system containers) collided: the second could not open its
// volume ("Device scalia-state already exists"). The name carries the VM's machine id, as the boot unit's %m does.
test("the state volume's mapper name carries the VM's machine id, so VMs sharing a kernel do not collide", async () => {
  const id = "0123456789abcdef0123456789abcdef";
  const host = fakeHost(provisionAnswer, { "/etc/machine-id": `${id}\n` });
  await Effect.runPromise(provisionStateVolume(false).pipe(Effect.provide(host.layer)));
  expect(host.calls).toContainEqual([
    "cryptsetup",
    "open",
    "--key-file",
    PASSPHRASE_FILE,
    LOOP,
    `scalia-state-${id}`,
  ]);
  expect(host.calls).toContainEqual(["mkfs.ext4", "-q", "-F", `/dev/mapper/scalia-state-${id}`]);
  expect(host.calls).toContainEqual(["cryptsetup", "close", `scalia-state-${id}`]);
});
