// The LUKS state volume and the vault record (T056, ADR-019, spike D6). The 0400 files of the sealed vault can sit inside a
// LUKS2 volume file, so a copy of the disk without the key shows only ciphertext. vault.provision (provisionVault) makes
// the choice once and writes it to VAULT_RECORD_FILE: the record is the authority for the backend, and seal.ts reads it on
// every operation. The boot unit (packaging/agent/systemd/scalia-state-luks.service) opens and mounts the volume
// before agent-exec starts; seal.ts refuses to write while it is not mounted from the volume.
//
// Why the key is sealed this way: where a TPM is usable, systemd-creds seals the volume key to it (the key file is a
// credential that only this VM's TPM opens). Where none is usable, the key is a 0400 passphrase file made at provisioning.
// That file lives on the same disk as the volume, so it stops a copy of the volume file alone, not a copy of the whole
// disk: whole-disk encryption of the root filesystem is the host's job (ADR-019) and is what covers that case.

import type { VaultProvisionOperation } from "@scalia/contracts";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { CommandRunner } from "@/exec/command";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type LuksRefusal = Refusal<
  | "volume-exists"
  | "record-exists"
  | "tpm-unavailable"
  | "volume-failed"
  | "key-failed"
  | "layout-unreadable"
>;

export const STATE_DIR = "/var/lib/scalia-exec";
export const STATE_VOLUME_FILE = `${STATE_DIR}/state.luks`;
// The device-mapper name of the state volume. The device-mapper namespace is the kernel's, so the name carries this VM's machine
// id: VMs that share a kernel (LXD system containers, OrbStack) do not collide (bug state-mapper-shared-kernel). The boot unit
// opens the same name with systemd's %m specifier. A host with no readable machine id keeps the plain name.
export const MACHINE_ID_FILE = "/etc/machine-id";
export const stateMapperOf = (machineId: string): string => {
  const id = machineId.trim();
  return /^[0-9a-f]{32}$/.test(id) ? `scalia-state-${id}` : "scalia-state";
};
export const stateMapper = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return stateMapperOf(
    yield* fs.readFileString(MACHINE_ID_FILE).pipe(Effect.orElseSucceed(() => "")),
  );
});
// The volume key sealed by systemd-creds to the TPM, and the passphrase file where no TPM is usable. The boot unit loads
// whichever exists under the credential names state.tpm-key and state.passphrase.
export const TPM_KEY_FILE = `${STATE_DIR}/state.key.cred`;
export const PASSPHRASE_FILE = `${STATE_DIR}/state.passphrase`;
// The backend the operator chose, read by seal.ts on every operation. It is written once, last, by provisioning.
export const VAULT_RECORD_FILE = `${STATE_DIR}/vault.json`;
// tmpfs staging for the plain key while luksFormat reads it (a TPM host seals it from here, then it is removed).
const STAGE_DIR = "/run/scalia/luks";
const VOLUME_SIZE = "256M";
const LOOP_DEVICE = /\/dev\/loop\d+/;
const LOOP_LINE = /^\/dev\/loop\d+$/;
// The confirm word of the file option (the root-disk copies). It is the contract's literal (VaultProvisionOperation).
export const ROOT_DISK_CONFIRM = "root-disk-file-vault";

export const KeyKind = Schema.Literals(["tpm2", "passphrase"]);
export type KeyKind = typeof KeyKind.Type;
// The record names the backend: luks (with the key kind the volume was made with), tpm2, or file (the operator's choice).
export const VaultRecord = Schema.Union([
  Schema.Struct({ option: Schema.Literal("luks"), key: KeyKind }),
  Schema.Struct({ option: Schema.Literal("tpm2") }),
  Schema.Struct({ option: Schema.Literal("file") }),
  // The tombstone disk.wipe writes over the record: no backend, and the vault refuses to seal under it (seal.ts).
  Schema.Struct({ option: Schema.Literal("wiped") }),
  // The VM was provisioned with no vault: no volume, no copies. The vault refuses every use (seal.ts).
  Schema.Struct({ option: Schema.Literal("none") }),
]);
export type VaultRecord = typeof VaultRecord.Type;
export const VaultRecordJson = Schema.fromJsonString(VaultRecord);

// Pure: the key kind the provisioning uses on this host.
export const keyKindFor = (tpm: boolean): KeyKind => (tpm ? "tpm2" : "passphrase");

const refuse = (kind: LuksRefusal["kind"], cause: string, fix: string): LuksRefusal =>
  fail(kind, cause, fix).error;

// The TPM probe. The answer is the first non-empty line of STDOUT, and only these pairs count:
//   exit 0,  "yes"      a usable TPM (systemd: "yes" exits zero)
//   any non-zero exit except 126 and 127, "no"       no TPM
//   any non-zero exit except 126 and 127, "partial"  a TPM only partly usable
// The exit code of "no" and "partial" is an OR of bits (systemd 255 man page, EXIT STATUS), and the value differs by systemd
// version: systemd 255 on a VM with no TPM answers "partial" with 19, systemd 259 on the spike VM answers it with 27. So the
// word decides, and the exit code only has to say "systemd ran and did not say yes": 126 (not executable), 127 (not found)
// and -1 (could not start) are the shell's failures, never an answer.
// Anything else (exit 0 with "no" or "partial", another word, an empty stdout) is layout-unreadable.
// stderr is never parsed: on systemd 259 it carries "has been replaced by systemd-analyze has-tpm2. Redirecting invocation.",
// which is logged here so the notice reaches the journal.
export type TpmProbe = "yes" | "no" | "partial";
export type ProbeRefusal = Refusal<"layout-unreadable">;
export const probeTpm: Effect.Effect<TpmProbe, ProbeRefusal, CommandRunner> = Effect.gen(
  function* () {
    const runner = yield* CommandRunner;
    const probe = yield* runner.runStreams(["systemd-creds", "has-tpm2"]);
    if (probe.stderr !== "")
      yield* Effect.logInfo(
        `systemd-creds has-tpm2 notice (stderr): ${probe.stderr.slice(0, 500)}`,
      );
    const answer =
      probe.stdout
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line !== "") ?? "";
    // systemd ran and did not say yes: a non-zero exit that is not one of the shell's failures.
    const systemdSaidNotYes =
      probe.exitCode > 0 && probe.exitCode !== 126 && probe.exitCode !== 127;
    if (probe.exitCode === 0 && answer === "yes") return "yes";
    if (systemdSaidNotYes && answer === "no") return "no";
    if (systemdSaidNotYes && answer === "partial") return "partial";
    return yield* Effect.fail(
      fail(
        "layout-unreadable",
        `systemd-creds has-tpm2 exited ${probe.exitCode} with the stdout answer "${answer}" (expected yes with exit 0, or no and partial with a non-zero exit that is not 126 or 127): ${probe.stdout.slice(0, 1000)}`,
        "run systemd-creds has-tpm2 as root on this VM; the vault is not chosen until the probe gives a known answer",
      ).error,
    );
  },
);

// One command that must exit 0. Its output is returned; a failure names the command, its exit code and its output.
const step = (args: ReadonlyArray<string>, cause: string, fix: string) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const result = yield* runner.run(args);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          "volume-failed",
          `${cause}: ${args[0]} exited ${result.exitCode}: ${result.output}`,
          fix,
        ),
      );
    return result.output;
  });

// Best effort: the volume is closed and every loop device of the volume file is released. It looks the devices up by the
// file, not by the name losetup printed, so a loop that was attached but not parsed is released too.
const detach = Effect.gen(function* () {
  const runner = yield* CommandRunner;
  yield* runner.run(["cryptsetup", "close", yield* stateMapper]);
  const listed = yield* runner.run(["losetup", "-j", STATE_VOLUME_FILE, "-n", "-O", "NAME"]);
  for (const line of listed.output.split("\n")) {
    const device = line.trim();
    if (LOOP_LINE.test(device)) yield* runner.run(["losetup", "--detach", device]);
  }
}).pipe(Effect.asVoid);

const makeStateDirs = (fs: FileSystem.FileSystem) =>
  Effect.all([
    fs.makeDirectory(STATE_DIR, { recursive: true, mode: 0o700 }),
    fs.makeDirectory(STAGE_DIR, { recursive: true, mode: 0o700 }),
  ]).pipe(
    Effect.mapError((error) =>
      refuse(
        "volume-failed",
        `could not create the state directories: ${message(error)}`,
        "check that agent-exec, running as root, can create /var/lib/scalia-exec and /run/scalia",
      ),
    ),
  );

const writeOwned = (fs: FileSystem.FileSystem, file: string, text: string, mode: number) =>
  fs
    .writeFileString(file, text, { mode })
    .pipe(
      Effect.mapError((error) =>
        refuse(
          "key-failed",
          `could not write ${file}: ${message(error)}`,
          "check that agent-exec, running as root, can write under /var/lib/scalia-exec and /run",
        ),
      ),
    );

// Refuses when the volume file exists: a volume is never written over, and a record never names a backend a volume contradicts.
const requireNoVolume = (fs: FileSystem.FileSystem) =>
  Effect.gen(function* () {
    const present = yield* fs
      .exists(STATE_VOLUME_FILE)
      .pipe(
        Effect.mapError(() =>
          refuse(
            "volume-failed",
            `could not check ${STATE_VOLUME_FILE}`,
            "check that agent-exec, running as root, can read /var/lib/scalia-exec",
          ),
        ),
      );
    if (present)
      return yield* Effect.fail(
        refuse(
          "volume-exists",
          `${STATE_VOLUME_FILE} already exists, so the volume is provisioned`,
          "open it with systemctl start scalia-state-luks.service; provisioning never overwrites a volume",
        ),
      );
  });

// The record is written last: a crash before it leaves a volume with no record, which the vault refuses on every use.
export const recordVault = (fs: FileSystem.FileSystem, record: VaultRecord) =>
  Effect.gen(function* () {
    yield* makeStateDirs(fs);
    yield* writeOwned(fs, VAULT_RECORD_FILE, Schema.encodeSync(VaultRecordJson)(record), 0o600);
    return record;
  });

// Makes the state volume once. Refuses to touch an existing one, so a re-run never destroys the sealed copy.
// Returns the record that was written. The volume is opened and mounted by its unit (scalia-state-luks.service), started last.
export const provisionStateVolume = (
  tpm: boolean,
): Effect.Effect<VaultRecord, LuksRefusal, CommandRunner | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* requireNoVolume(fs);

    const key = keyKindFor(tpm);
    const stage = path.join(STAGE_DIR, "state.key");
    // 32 random bytes, base64: the key never goes on a command line, only into a file that luksFormat reads.
    const newKey = crypto.getRandomValues(new Uint8Array(32)).toBase64();

    const formatWith = (keyFile: string) =>
      Effect.gen(function* () {
        yield* step(
          ["truncate", "-s", VOLUME_SIZE, STATE_VOLUME_FILE],
          "could not size the volume file",
          "check that /var/lib/scalia-exec is on a filesystem with room for the volume",
        );
        yield* step(
          ["chmod", "0600", STATE_VOLUME_FILE],
          "could not restrict the volume file",
          "check that agent-exec, running as root, owns the volume file",
        );
        const attached = yield* step(
          ["losetup", "--find", "--show", STATE_VOLUME_FILE],
          "could not attach the volume file to a loop device",
          "check that the loop module is loaded and a loop device is free",
        );
        // From the attach on, every exit detaches: the device check below is inside the scope for that reason.
        yield* Effect.gen(function* () {
          const device = LOOP_DEVICE.exec(attached)?.[0];
          if (device === undefined)
            return yield* Effect.fail(
              refuse(
                "volume-failed",
                `losetup printed no loop device: ${attached}`,
                "check losetup works on this VM (losetup --find --show)",
              ),
            );
          yield* step(
            [
              "cryptsetup",
              "luksFormat",
              "--batch-mode",
              "--type",
              "luks2",
              "--pbkdf",
              "argon2id",
              // The key is 32 random bytes, so the KDF only adds a bounded cost; these caps keep formatting near a minute
              // on a small VM (uncapped argon2id took ~47 s here).
              "--pbkdf-memory",
              "65536",
              "--iter-time",
              "500",
              "--key-file",
              keyFile,
              device,
            ],
            "could not format the volume",
            "check the key file exists and cryptsetup is installed (cryptsetup --version)",
          );
          const mapper = yield* stateMapper;
          yield* step(
            ["cryptsetup", "open", "--key-file", keyFile, device, mapper],
            "could not open the new volume",
            "check the key file matches the volume that was just formatted",
          );
          // The mapper node is made by udev after cryptsetup returns; mkfs must not run before it exists.
          yield* step(
            ["udevadm", "settle"],
            "udev did not finish creating the volume node",
            "check that systemd-udevd is running (systemctl is-active systemd-udevd)",
          );
          yield* step(
            ["mkfs.ext4", "-q", "-F", `/dev/mapper/${mapper}`],
            "could not make a filesystem in the volume",
            "check that mkfs.ext4 is installed on the VM (e2fsprogs)",
          );
          yield* step(
            ["cryptsetup", "close", mapper],
            "could not close the new volume",
            `check that nothing holds /dev/mapper/${mapper} open`,
          );
        }).pipe(Effect.ensuring(detach));
      });

    const body = Effect.gen(function* () {
      yield* makeStateDirs(fs);
      let keyFile: string;
      if (key === "tpm2") {
        // The plain key is staged in tmpfs only; systemd-creds seals it to this VM's TPM, and it is removed after formatting.
        // A stage left by a run that died is removed first: writeOwned keeps the mode of a file that already exists.
        yield* fs.remove(stage, { force: true }).pipe(Effect.ignore);
        yield* writeOwned(fs, stage, newKey, 0o600);
        yield* step(
          [
            "systemd-creds",
            "encrypt",
            "--with-key=tpm2",
            "--name=scalia-state",
            stage,
            TPM_KEY_FILE,
          ],
          "could not seal the volume key to the TPM",
          "check the TPM is usable (systemd-creds has-tpm2); the passphrase option is the fallback where there is none",
        );
        keyFile = stage;
      } else {
        yield* fs.remove(PASSPHRASE_FILE, { force: true }).pipe(Effect.ignore);
        yield* writeOwned(fs, PASSPHRASE_FILE, newKey, 0o400);
        keyFile = PASSPHRASE_FILE;
      }
      // A failed run removes the volume and key it made (bug vault-failed-provision-leftover): they never held a sealed copy, since
      // the record is written last, and left behind they would refuse every retry. requireNoVolume above guarantees they are
      // this run's own. formatWith has released the loop device by then.
      yield* formatWith(keyFile).pipe(
        Effect.onError(() =>
          Effect.all(
            [STATE_VOLUME_FILE, key === "tpm2" ? TPM_KEY_FILE : PASSPHRASE_FILE].map((file) =>
              fs.remove(file, { force: true }).pipe(Effect.ignore),
            ),
          ),
        ),
      );
      const record = yield* recordVault(fs, { option: "luks", key });
      // The opener ran at boot, before the volume existed, and was skipped (bug vault-volume-closed-after-provision): start it
      // now, so the first seal lands in the volume. The record stays on a failed start: the volume is good, the unit can retry.
      yield* step(
        ["systemctl", "start", "scalia-state-luks.service"],
        "could not open the new volume with its unit",
        "check the unit with journalctl -u scalia-state-luks.service, then start it again (systemctl start scalia-state-luks.service)",
      );
      return record;
    });
    return yield* body.pipe(Effect.ensuring(fs.remove(stage, { force: true }).pipe(Effect.ignore)));
  });

// Whether the record names the backend the operation asks for. A file choice on a host with no TPM is recorded as luks with
// the passphrase key (see provisionVault), so both shapes name file.
const recordNames = (record: VaultRecord, option: VaultProvisionOperation["option"]): boolean =>
  option === "luks"
    ? record.option === "luks" && record.key === "tpm2"
    : option === "tpm2"
      ? record.option === "tpm2"
      : option === "file"
        ? record.option === "file" || (record.option === "luks" && record.key === "passphrase")
        : record.option === "none";

// The vault's one provisioning, from vault.provision. A record that names a backend is never replaced: the record is the
// authority for the backend, so a second provisioning that names another one would change it silently. The same option again
// is answered with the record, as success, and runs no command. A tombstone (wiped) or a none record names no backend, so it
// is replaced. A record that is present but does not decode is never replaced. Nothing is chosen for the operator:
//   luks   the state volume, keyed to the TPM. A host without a usable TPM is refused (cause and fix), never given a
//          passphrase key silently.
//   tpm2   the copies sealed to the TPM, no volume. Refused without a usable TPM.
//   file   the operator's confirm word (checked by the schema) is the consent for weaker keys. A usable TPM gives the root-disk
//          copies (record file); with no usable TPM the volume is keyed by a 0400 passphrase file on the same disk (record luks,
//          key passphrase), which still stops a copy of state.luks alone.
//   none   no vault: the record only. No probe runs and no volume is written; the vault refuses every use.
export const provisionVault = (
  op: VaultProvisionOperation,
): Effect.Effect<VaultRecord, LuksRefusal, CommandRunner | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const recorded = yield* fs
      .exists(VAULT_RECORD_FILE)
      .pipe(
        Effect.mapError(() =>
          refuse(
            "volume-failed",
            `could not check ${VAULT_RECORD_FILE}`,
            "check that agent-exec, running as root, can read /var/lib/scalia-exec",
          ),
        ),
      );
    // The record when it decodes; undefined when it is absent or unreadable or does not decode.
    const current = recorded
      ? yield* fs.readFileString(VAULT_RECORD_FILE).pipe(
          Effect.map((text) =>
            Option.getOrUndefined(Schema.decodeUnknownOption(VaultRecordJson)(text)),
          ),
          Effect.orElseSucceed((): VaultRecord | undefined => undefined),
        )
      : undefined;
    const replaceable = current?.option === "wiped" || current?.option === "none";
    if (recorded && !replaceable) {
      if (current !== undefined && recordNames(current, op.option)) return current;
      return yield* Effect.fail(
        refuse(
          "record-exists",
          `${VAULT_RECORD_FILE} already records the vault's backend, and provisioning never changes it`,
          "the VM is provisioned; use the backend the record names",
        ),
      );
    }
    if (op.option === "none") {
      yield* requireNoVolume(fs);
      return yield* recordVault(fs, { option: "none" });
    }
    if (op.option === "luks") {
      const probe = yield* probeTpm;
      if (probe !== "yes")
        return yield* Effect.fail(
          refuse(
            "tpm-unavailable",
            `this VM has no usable TPM (systemd-creds has-tpm2 answered ${probe}), so the volume key cannot be sealed to it`,
            "make the TPM usable (systemd-creds has-tpm2 must answer yes), or provision the vault with option file and the confirm word to accept the weaker keys",
          ),
        );
      return yield* provisionStateVolume(true);
    }
    if (op.option === "tpm2") {
      const probe = yield* probeTpm;
      if (probe !== "yes")
        return yield* Effect.fail(
          refuse(
            "tpm-unavailable",
            `this VM has no usable TPM (systemd-creds has-tpm2 answered ${probe}), so the copies cannot be sealed to it`,
            "make the TPM usable (systemd-creds has-tpm2 must answer yes), or provision the vault with option file and the confirm word",
          ),
        );
      yield* requireNoVolume(fs);
      return yield* recordVault(fs, { option: "tpm2" });
    }
    const probe = yield* probeTpm;
    if (probe !== "yes") return yield* provisionStateVolume(false);
    yield* requireNoVolume(fs);
    return yield* recordVault(fs, { option: "file" });
  });
