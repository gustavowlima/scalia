// Sealed local copy (T056, ADR-019). The agent keeps what it must reopen without the panel (the secrets it delivered,
// the WireGuard key) in one vault. The backend is the one the vault record names (VAULT_RECORD_FILE, written once by the
// vault.provision operation). No operation infers a backend from what is missing on disk:
//   luks  the record names the LUKS state volume (exec/luks.ts): 0400 files inside it, refused unless the volume is
//         mounted from /dev/mapper/scalia-state. A record that names it with no volume file is refused too;
//   tpm2  the record names the TPM: each copy is sealed by systemd-creds to this VM's TPM, with no volume;
//   file  the record names the operator's file choice: 0400 files on the root disk. Its risk is documented in ADR-019.
//   none  the VM was provisioned with no vault: every operation is refused (vault-none); wiped (a tombstone) is refused too.
// No record is refused (record-missing). Only a dev build that provides DevProbeFallback picks a backend by probing.
// The LUKS passphrase file (no TPM) sits on the same disk as the volume, and whoever can read it as root can open the
// volume. This layer defends a copy of state.luks taken without state.passphrase, not a root compromise.
// Callers see one service with exists, seal and open, so a test replaces the whole backend with a fake.

import { Context, Effect, FileSystem, Layer, Option, Path, Predicate, Schema } from "effect";
import { CommandRunner } from "@/exec/command";
import {
  probeTpm,
  ROOT_DISK_CONFIRM,
  recordVault,
  STATE_VOLUME_FILE,
  stateMapper,
  VAULT_RECORD_FILE,
  type VaultRecord,
  VaultRecordJson,
} from "@/exec/luks";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type SealRefusal = Refusal<
  | "invalid-name"
  | "seal-failed"
  | "open-failed"
  | "volume-missing"
  | "record-invalid"
  | "record-missing"
  | "vault-wiped"
  | "vault-none"
  | "layout-unreadable"
>;
type Backend = "tpm" | "luks" | "file";

// Dev builds only: with no record, choose the backend by probing the TPM (usable: tpm2 record; no or partial: file record),
// and write that record, so no copy exists without one. The dev build must give the confirm word of the file option
// (ROOT_DISK_CONFIRM): Layer.succeed(DevProbeFallback, ROOT_DISK_CONFIRM). Nothing in the production entry provides it, so a
// production VM with no record is refused.
export const DevProbeFallback = Context.Reference<string | undefined>("agent/DevProbeFallback", {
  defaultValue: () => undefined,
});

export type Vault = {
  readonly exists: (name: string) => Effect.Effect<boolean, SealRefusal>;
  readonly seal: (name: string, plaintext: string) => Effect.Effect<void, SealRefusal>;
  readonly open: (name: string) => Effect.Effect<string, SealRefusal>;
};

// ponytail: fixed directories; a second vault root needs them passed in.
// Root-only state of agent-exec, ADR-019. It is not under /var/lib/scalia, which agent-net owns.
export const SEALED_DIR = "/var/lib/scalia-exec/sealed";
const RUN_DIR = "/run/scalia/seal";
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

// The cause of a vault entry that does not decode. It names the path and the kind of error, never the error's message:
// a JSON or schema message can quote the bytes it failed on, and those bytes can be a secret value.
export const undecodedCause = (name: string, error: unknown): string =>
  `${SEALED_DIR}/${name}.sealed does not decode (${Predicate.isError(error) ? error.name : "unknown error"})`;

const checkName = (name: string): SealRefusal | null =>
  NAME.test(name)
    ? null
    : fail(
        "invalid-name",
        `vault name "${name}" is not lowercase letters, digits and dashes`,
        "use a name made of lowercase letters, digits and dashes",
      ).error;

export class SealVault extends Context.Service<SealVault>()("agent/SealVault", {
  make: Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* CommandRunner;
    const probeFallback = yield* DevProbeFallback;
    // The probe needs the runner this vault was built with, so the same runner answers every command of this vault.
    const tpmProbe = probeTpm.pipe(Effect.provideService(CommandRunner, runner));

    const ensureDirs = Effect.all([
      fs.makeDirectory(SEALED_DIR, { recursive: true, mode: 0o700 }),
      fs.makeDirectory(RUN_DIR, { recursive: true, mode: 0o700 }),
    ]);
    const fileFailure =
      (kind: SealRefusal["kind"], cause: string, fix: string) =>
      (error: unknown): SealRefusal =>
        fail(kind, `${cause}: ${message(error)}`, fix).error;

    // A seal is written to a temp file and renamed over the target: a crash leaves the old copy or the new one.
    const sealedPath = (name: string) => path.join(SEALED_DIR, `${name}.sealed`);

    // Plaintext a run left in tmpfs when it died between staging and removing it (SIGKILL, a crash). Removed once, before the
    // first operation of this process: an operation in flight owns the files it staged, so the sweep never runs per operation.
    let swept = false;
    const sweepStaged = Effect.gen(function* () {
      const names = yield* fs
        .readDirectory(RUN_DIR)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      yield* Effect.forEach(
        names.filter((name) => name.endsWith(".plain") || name.endsWith(".open")),
        (name) => fs.remove(path.join(RUN_DIR, name), { force: true }).pipe(Effect.ignore),
        { discard: true },
      );
    });

    const tpmSeal = (name: string, plaintext: string): Effect.Effect<void, SealRefusal> =>
      Effect.gen(function* () {
        const plain = path.join(RUN_DIR, `${name}.plain`);
        const out = `${sealedPath(name)}.tmp`;
        // The staged plaintext is removed on every exit path, a failed write included.
        yield* Effect.gen(function* () {
          yield* fs
            .writeFileString(plain, plaintext, { mode: 0o600 })
            .pipe(
              Effect.mapError(
                fileFailure(
                  "seal-failed",
                  "could not stage plaintext in tmpfs",
                  "check that /run/scalia is writable by the agent",
                ),
              ),
            );
          const result = yield* runner.run([
            "systemd-creds",
            "encrypt",
            "--with-key=tpm2",
            `--name=${name}`,
            plain,
            out,
          ]);
          if (result.exitCode !== 0)
            return yield* Effect.fail(
              fail(
                "seal-failed",
                `systemd-creds encrypt exited ${result.exitCode}: ${result.output}`,
                "check the TPM is usable (systemd-creds has-tpm2) and retry",
              ).error,
            );
        }).pipe(Effect.ensuring(fs.remove(plain, { force: true }).pipe(Effect.ignore)));
        yield* fs
          .rename(out, sealedPath(name))
          .pipe(
            Effect.mapError(
              fileFailure(
                "seal-failed",
                "could not move the sealed copy into place",
                "check the sealed directory is writable",
              ),
            ),
          );
      });

    const tpmOpen = (name: string): Effect.Effect<string, SealRefusal> =>
      Effect.gen(function* () {
        const plain = path.join(RUN_DIR, `${name}.open`);
        // After a reboot /run is empty, so the staging directory is made on the way in as well as on the way out.
        yield* fs
          .makeDirectory(RUN_DIR, { recursive: true, mode: 0o700 })
          .pipe(
            Effect.mapError(
              fileFailure(
                "open-failed",
                "could not create the staging directory",
                "check that /run/scalia is writable by the agent",
              ),
            ),
          );
        // The opened plaintext is removed on every exit path: a failed decrypt or read leaves no copy in tmpfs.
        return yield* Effect.gen(function* () {
          const result = yield* runner.run([
            "systemd-creds",
            "decrypt",
            `--name=${name}`,
            sealedPath(name),
            plain,
          ]);
          if (result.exitCode !== 0)
            return yield* Effect.fail(
              fail(
                "open-failed",
                `systemd-creds decrypt exited ${result.exitCode}: ${result.output}`,
                "the sealed copy was made on another TPM or was changed; restore it or deliver the secrets again",
              ).error,
            );
          return yield* fs
            .readFileString(plain)
            .pipe(
              Effect.mapError(
                fileFailure(
                  "open-failed",
                  "could not read the opened copy",
                  "check /run/scalia is readable by the agent",
                ),
              ),
            );
        }).pipe(Effect.ensuring(fs.remove(plain, { force: true }).pipe(Effect.ignore)));
      });

    // `mountCheck` is the luks backend's mount check. It runs before the write and again after it: a write that landed on the
    // root disk (the mount went away) is overwritten with zeros and removed, and the operation is refused. The overwrite is
    // best effort, as in disk.wipe: a copy-on-write filesystem may keep the old blocks elsewhere.
    const fileSeal = (
      name: string,
      plaintext: string,
      mountCheck: Effect.Effect<void, SealRefusal> | undefined,
    ): Effect.Effect<void, SealRefusal> => {
      const target = sealedPath(name);
      const temp = `${target}.tmp`;
      const scrubCopy = fs
        .writeFile(temp, new Uint8Array(new TextEncoder().encode(plaintext).byteLength), {
          flag: "r+",
        })
        .pipe(Effect.ignore, Effect.andThen(fs.remove(temp, { force: true }).pipe(Effect.ignore)));
      return Effect.gen(function* () {
        if (mountCheck !== undefined) yield* mountCheck;
        yield* fs
          .writeFileString(temp, plaintext, { mode: 0o400 })
          .pipe(
            Effect.mapError(
              fileFailure(
                "seal-failed",
                "could not write the sealed copy",
                "check the sealed directory is writable",
              ),
            ),
          );
        if (mountCheck !== undefined) yield* mountCheck.pipe(Effect.tapError(() => scrubCopy));
        yield* fs
          .rename(temp, target)
          .pipe(
            Effect.mapError(
              fileFailure(
                "seal-failed",
                "could not move the sealed copy into place",
                "check the sealed directory is writable",
              ),
            ),
          );
      });
    };

    const fileOpen = (name: string): Effect.Effect<string, SealRefusal> =>
      fs
        .readFileString(sealedPath(name))
        .pipe(
          Effect.mapError(
            fileFailure(
              "open-failed",
              "could not read the sealed copy",
              "check the sealed copy exists and the agent can read it",
            ),
          ),
        );

    // The LUKS backend writes only inside the volume, so the sealed directory must be mounted from the volume's mapper
    // device. A tmpfs or any other mount on the directory is not the volume, and an unmounted directory is a plain
    // directory on the root disk: both are refused, so the write never lands there.
    const volumeSource = `/dev/mapper/${yield* stateMapper}`;
    const notInVolume = (cause: string) =>
      fail(
        "volume-missing",
        cause,
        "start the unit that opens it (systemctl start scalia-state-luks.service); if the unit is missing, provision the vault again",
      ).error;
    const requireVolume: Effect.Effect<void, SealRefusal> = Effect.gen(function* () {
      const mounted = yield* runner.run([
        "findmnt",
        "-n",
        "-o",
        "SOURCE",
        "--mountpoint",
        SEALED_DIR,
      ]);
      // One line per mount entry: inside a unit's mount namespace the volume's entry is listed twice (bug vault-mount-namespace).
      // Every line must be the volume; any other source is a filesystem stacked on it, which would take the writes.
      const sources = mounted.output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
      if (
        mounted.exitCode === 0 &&
        sources.length > 0 &&
        sources.every((source) => source === volumeSource)
      )
        return;
      if (mounted.exitCode === 0)
        return yield* Effect.fail(
          notInVolume(
            `${SEALED_DIR} is mounted from "${mounted.output}", not from ${volumeSource}, so the sealed copy would not land in the state volume`,
          ),
        );
      // findmnt exits 1 when the directory is not a mount point.
      if (mounted.exitCode === 1)
        return yield* Effect.fail(
          notInVolume(
            `the LUKS state volume is not open and mounted at ${SEALED_DIR}, so the sealed copy would land on the root disk`,
          ),
        );
      return yield* Effect.fail(
        fail(
          "layout-unreadable",
          `findmnt could not check ${SEALED_DIR} (exit ${mounted.exitCode}): ${mounted.output}`,
          "check that findmnt (util-linux) is installed and that agent-exec, running as root, can run it",
        ).error,
      );
    });

    // The backend for one operation. The record and the volume file are read on every call, so a record written after
    // start is seen. A check that fails is a refusal, never taken to mean "absent": that is how a volume could be skipped.
    const unreadable = fileFailure(
      "layout-unreadable",
      "could not read the vault record or the state volume",
      "check that agent-exec, running as root, can read /var/lib/scalia-exec",
    );
    const chooseBackend: Effect.Effect<Backend, SealRefusal> = Effect.gen(function* () {
      const recorded = yield* fs.exists(VAULT_RECORD_FILE).pipe(Effect.mapError(unreadable));
      const volume = yield* fs.exists(STATE_VOLUME_FILE).pipe(Effect.mapError(unreadable));
      if (!recorded) {
        // A volume with no record is a provisioning that stopped before the record was written: its sealed copy would go
        // to the root disk if any other backend were chosen.
        if (volume)
          return yield* Effect.fail(
            fail(
              "record-invalid",
              `${STATE_VOLUME_FILE} exists but ${VAULT_RECORD_FILE} does not, so the vault backend is unknown`,
              "restore vault.json from the provisioning record; if the volume never held a sealed copy, delete state.luks and provision the vault again",
            ).error,
          );
        if (probeFallback !== ROOT_DISK_CONFIRM)
          return yield* Effect.fail(
            fail(
              "record-missing",
              `${VAULT_RECORD_FILE} does not exist, so no backend is chosen for the vault`,
              "provision the vault once with the vault.provision operation, choosing luks, tpm2 or file",
            ).error,
          );
        // Dev builds only: a usable TPM is the tpm2 record, anything else the file record. The record is written before the
        // backend is used, so the copies never exist without one.
        const probe = yield* tpmProbe;
        const record: VaultRecord = probe === "yes" ? { option: "tpm2" } : { option: "file" };
        yield* recordVault(fs, record).pipe(
          Effect.mapError((refusal) => fail("seal-failed", refusal.cause, refusal.fix).error),
        );
        return probe === "yes" ? "tpm" : "file";
      }
      const text = yield* fs.readFileString(VAULT_RECORD_FILE).pipe(Effect.mapError(unreadable));
      const decoded = Schema.decodeUnknownOption(VaultRecordJson)(text);
      if (Option.isNone(decoded))
        return yield* Effect.fail(
          fail(
            "record-invalid",
            `${VAULT_RECORD_FILE} does not decode, so the vault backend is unknown`,
            "restore vault.json from the provisioning record, or provision the vault again",
          ).error,
        );
      const option = decoded.value.option;
      // The tombstone disk.wipe writes: the state was wiped, so nothing is sealed under the old backend, and the record stays.
      // none: the VM was provisioned with no vault. Nothing is sealed or read, and no volume is looked for.
      if (option === "none")
        return yield* Effect.fail(
          fail(
            "vault-none",
            "this VM was provisioned without a vault",
            "provision the vault with vault.provision option luks, tpm2 or file, after the VM is re-registered",
          ).error,
        );
      if (option === "wiped")
        return yield* Effect.fail(
          fail(
            "vault-wiped",
            "the VM's state was wiped; the vault cannot be sealed again",
            "provision the vault again with vault.provision after the VM is re-registered",
          ).error,
        );
      if (option === "luks") {
        if (!volume)
          return yield* Effect.fail(
            fail(
              "volume-missing",
              `${VAULT_RECORD_FILE} names the LUKS state volume, but ${STATE_VOLUME_FILE} is missing`,
              "restore state.luks from the host's backup; the vault is not written to the root disk in its place",
            ).error,
          );
        return "luks";
      }
      // tpm2 and file name a backend with no volume: a volume file beside such a record contradicts it.
      if (volume)
        return yield* Effect.fail(
          fail(
            "record-invalid",
            `${STATE_VOLUME_FILE} exists but ${VAULT_RECORD_FILE} names the ${option} backend, which has no volume`,
            "restore vault.json from the provisioning record, or remove state.luks if the volume was never used",
          ).error,
        );
      return option === "tpm2" ? "tpm" : "file";
    });

    // Each operation runs on the backend chosen for it; the LUKS backend first requires the mounted volume.
    const onBackend = <A>(
      run: (backend: Backend) => Effect.Effect<A, SealRefusal>,
    ): Effect.Effect<A, SealRefusal> =>
      Effect.gen(function* () {
        if (!swept) {
          swept = true;
          yield* sweepStaged;
        }
        const backend = yield* chooseBackend;
        if (backend === "luks") yield* requireVolume;
        return yield* run(backend);
      });

    const vault: Vault = {
      exists: (name) => {
        const refused = checkName(name);
        if (refused) return Effect.fail(refused);
        return onBackend(() =>
          fs
            .exists(sealedPath(name))
            .pipe(
              Effect.mapError(
                fileFailure(
                  "seal-failed",
                  "could not check the sealed copy",
                  "check the sealed directory is readable",
                ),
              ),
            ),
        );
      },
      seal: (name, plaintext) => {
        const refused = checkName(name);
        if (refused) return Effect.fail(refused);
        return onBackend((backend) =>
          Effect.gen(function* () {
            yield* ensureDirs.pipe(
              Effect.mapError(
                fileFailure(
                  "seal-failed",
                  "could not create the vault directories",
                  "check that agent-exec, running as root, can create /var/lib/scalia-exec and /run/scalia",
                ),
              ),
            );
            return yield* backend === "tpm"
              ? tpmSeal(name, plaintext)
              : fileSeal(name, plaintext, backend === "luks" ? requireVolume : undefined);
          }),
        );
      },
      open: (name) => {
        const refused = checkName(name);
        if (refused) return Effect.fail(refused);
        return onBackend((backend) => (backend === "tpm" ? tpmOpen(name) : fileOpen(name)));
      },
    };
    return vault;
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
