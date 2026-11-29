// disk.wipe (T074): the decommission of a VM's state. The wipe runs only when the two checks pass: no replica runs here,
// and the VM's certificate is no longer live. Then it closes and erases the LUKS volume, overwrites the key files, and
// removes the state in an order that keeps the certificate evidence until the keys are gone. The confirm word is part of
// the operation's schema (contracts), so a wipe without it never reaches this module.

import { EDGE_CERT_DIR, SECRETS_ROOT } from "@scalia/contracts";
import { Effect, FileSystem, Path, Schema } from "effect";
import { CommandRunner } from "@/exec/command";
import {
  PASSPHRASE_FILE,
  STATE_VOLUME_FILE,
  stateMapper,
  TPM_KEY_FILE,
  VAULT_RECORD_FILE,
} from "@/exec/luks";
import { QUADLET_DIR, runningUnits, SUFFIX } from "@/exec/replicas";
import { SEALED_DIR } from "@/exec/seal";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";
import { AGENT_STATE_DIR, IDENTITY_FILE, VAULT_MARKER_FILE } from "@/state-dir";

type Services = CommandRunner | FileSystem.FileSystem | Path.Path;
type WipeRefusal = Refusal<"executor">;

// A loop device as losetup names it.
const LOOP_DEVICE = /^\/dev\/loop\d+$/;

// The VM's durable state. Order matters: the sealed keys go first, the edge's runtime state next, and agent-net's directory
// last, because identity.json (the certificate evidence certificateLive reads) lives there and must outlast the keys.
export const STATE_DIRS = ["/var/lib/scalia-exec", "/var/lib/caddy", "/var/lib/scalia"] as const;
// Where agent-net keeps the certificate the panel issued: the same state directory agent-net uses (state-dir.ts, main.ts).
export const IDENTITY_PATH = `${AGENT_STATE_DIR}/${IDENTITY_FILE}`;
// The vault marker agent-net's first boot reads (state-dir.ts). The wipe writes it as wiped and keeps it.
export const VAULT_MARKER_PATH = `${AGENT_STATE_DIR}/${VAULT_MARKER_FILE}`;

const refuse = (cause: string, fix: string): WipeRefusal => fail("executor", cause, fix).error;

const IdentityFile = Schema.fromJsonString(Schema.Struct({ certificatePem: Schema.String }));

const existsOrRefuse = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .exists(path)
      .pipe(
        Effect.mapError(() =>
          refuse(
            `could not check whether ${path} exists, so the wipe cannot know what to erase`,
            "check that agent-exec, running as root, can read the state directories, then send disk.wipe again",
          ),
        ),
      );
  });

// The names in a directory, or none when the directory is absent. Any other error is a refusal.
const listIfPresent = (
  dir: string,
): Effect.Effect<ReadonlyArray<string>, WipeRefusal, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* existsOrRefuse(dir))) return [];
    return yield* fs
      .readDirectory(dir)
      .pipe(
        Effect.mapError(() =>
          refuse(
            `could not list ${dir}`,
            "check that agent-exec, running as root, can read the state directories, then send disk.wipe again",
          ),
        ),
      );
  });

// A certificate is live while it has not expired. openssl must first read the file as a certificate (a file it cannot
// parse is a refusal, not "no certificate"); then `-checkend 0` exits 0 while the certificate is valid and 1 once it has
// expired. The panel revokes the certificate first, but the VM cannot see the revocation, so the date is the only evidence
// it has: a certificate that is revoked and not yet expired keeps the wipe waiting. An identity file that is absent is not
// "no certificate": the VM's certificate is then unknown, and the wipe refuses rather than assume it is retired.
export const certificateLive: Effect.Effect<boolean, WipeRefusal, Services> = Effect.gen(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    if (!(yield* existsOrRefuse(IDENTITY_PATH)))
      return yield* Effect.fail(
        refuse(
          `${IDENTITY_PATH} is absent, so the VM certificate is unknown and the wipe cannot tell whether the VM is still in use`,
          `check that the VM's identity.json is in the agent state directory ${AGENT_STATE_DIR}, then send disk.wipe again; the wipe waits until the certificate is known`,
        ),
      );
    const text = yield* fs
      .readFileString(IDENTITY_PATH)
      .pipe(
        Effect.mapError(() =>
          refuse(
            `could not read ${IDENTITY_PATH}, so the VM certificate cannot be checked`,
            "check that agent-exec, running as root, can read the state directory, then send disk.wipe again",
          ),
        ),
      );
    const identity = Schema.decodeUnknownOption(IdentityFile)(text);
    if (identity._tag === "None")
      return yield* Effect.fail(
        refuse(
          `${IDENTITY_PATH} is not an identity file, so the VM certificate cannot be checked`,
          "inspect the file; the wipe waits until the certificate is known",
        ),
      );
    const pem = identity.value.certificatePem;
    const parsed = yield* runner.run(["openssl", "x509", "-noout"], pem);
    if (parsed.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `${IDENTITY_PATH} does not hold a certificate openssl can read: ${parsed.output.slice(0, 1000)}`,
          "check that identity.json holds the PEM certificate the panel issued; the wipe waits until it is known",
        ),
      );
    const checked = yield* runner.run(["openssl", "x509", "-noout", "-checkend", "0"], pem);
    if (checked.exitCode === 0) return true;
    if (checked.exitCode === 1) return false;
    return yield* Effect.fail(
      refuse(
        `openssl could not check the VM certificate's expiry: ${checked.output.slice(0, 1000)}`,
        "check that openssl is installed on the VM, then send disk.wipe again",
      ),
    );
  },
);

// The two checks of disk.wipe. Returns the names of the replica units to remove, once both pass. A unit that is activating
// counts as running (runningUnits), so a restart backoff refuses the wipe instead of passing it.
const checkWipe: Effect.Effect<ReadonlyArray<string>, WipeRefusal, Services> = Effect.gen(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const running = yield* runningUnits;
    if (running.length > 0)
      return yield* Effect.fail(
        refuse(
          `${running.length} replica(s) still run on this VM: ${running.join(", ")}`,
          "move each replica away with replica.stop on this VM after its copy runs elsewhere, then send disk.wipe again",
        ),
      );
    if (yield* certificateLive)
      return yield* Effect.fail(
        refuse(
          "the VM certificate is still valid, so the VM may still be in use",
          "revoke the VM's certificate at the panel and wait until it expires, then send disk.wipe again",
        ),
      );
    const files = yield* fs
      .readDirectory(QUADLET_DIR)
      .pipe(Effect.orElseSucceed((): string[] => []));
    return files
      .filter((file) => file.endsWith(SUFFIX))
      .map((file) => file.slice(0, -SUFFIX.length));
  },
);

// Overwrites a file with zeros of its own length, in place: writeFile with flag r+ does not truncate, so the bytes are
// written over the ones that were there. This is best effort on the same disk. A journaling or copy-on-write filesystem
// may keep the old blocks elsewhere, so it does not erase the data by itself; the LUKS keyslots are erased for that.
const overwriteWithZeros = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    yield* fs.writeFile(path, new Uint8Array(Number(info.size)), { flag: "r+" });
  }).pipe(
    Effect.mapError((error) =>
      refuse(
        `could not overwrite ${path}: ${message(error)}`,
        "check that agent-exec, running as root, can write the file; the wipe is not complete",
      ),
    ),
  );

// The wiped marks, written before the first key is touched: the tombstone (the vault refuses to seal under the old backend,
// and a provisioning may replace it) and the marker (agent-net's first boot does not send vault.provision over a wiped VM).
// The marker goes first: if the tombstone then fails, the wipe is refused and the marker alone does no harm. Both are
// written, or the wipe refuses having overwritten and removed nothing.
const markWiped = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const text = `${JSON.stringify({ option: "wiped" })}\n`;
  yield* fs
    .makeDirectory(AGENT_STATE_DIR, { recursive: true })
    .pipe(
      Effect.mapError((error) =>
        refuse(
          `${AGENT_STATE_DIR} could not be created for the wiped marker: ${message(error)}`,
          "check that agent-exec, running as root, can create the agent state directory; the wipe is not complete",
        ),
      ),
    );
  for (const file of [VAULT_MARKER_PATH, VAULT_RECORD_FILE]) {
    yield* fs
      .writeFileString(file, text, { mode: 0o600 })
      .pipe(
        Effect.mapError((error) =>
          refuse(
            `${file} could not be written as the wiped marker: ${message(error)}`,
            "check that agent-exec, running as root, can write the vault record and the agent state directory; the wipe is not complete",
          ),
        ),
      );
  }
});

// The whole wipe, in one effect so its order is visible in one place. The sealed files live inside the LUKS volume (the boot
// unit mounts it at SEALED_DIR), so the key files are overwritten while that mount is still up:
//   1. the checks (no replica unit is running, the certificate is not live); then each replica unit is stopped (systemctl
//      stop), so a unit that a start raced in between the check and here does not outlive the wipe. A refused stop leaves the
//      vault as it was;
//   2. the wiped marks (markWiped): the tombstone in the vault record and the vault marker. Both exist before any key is
//      overwritten, so a wipe that stops after this point still leaves the vault refusing and agent-net's first boot quiet;
//   3. the key files are overwritten with zeros in place (see overwriteWithZeros), sealed entries included;
//   4. the volume is released the way its boot unit releases it: the mount comes down, the mapper is closed, and the loop
//      device that holds state.luks is detached. A volume that is not open has nothing to release;
//   5. the LUKS keyslots of the volume file are erased (luksErase). This clears the keyslots of state.luks at its own path
//      only: a copy of that file taken before this wipe keeps its keyslots and still opens with the key material that was
//      on the VM when the copy was taken, and the wipe cannot reach such a copy. A VM without LUKS has no volume file and
//      skips this step;
//   6. removals: the keys' directory, the edge's directory, the replica unit files, a daemon-reload so systemd drops the
//      removed units (the reload comes after the removal: a reload first would load the file again), identity.json, then
//      agent-net's state except the vault marker, which stays so the first boot does not provision the wiped VM again.
// A refusal at any step stops the wipe. A retry runs the checks again, and identity.json stays until the keys are gone.
export const wipeState: Effect.Effect<void, WipeRefusal, Services> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathOf = yield* Path.Path;
  const runner = yield* CommandRunner;
  const units = yield* checkWipe;
  for (const name of units) {
    const stopped = yield* runner.run(["systemctl", "stop", `${name}.service`]);
    if (stopped.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `systemctl stop ${name}.service exited ${stopped.exitCode}: ${stopped.output.slice(0, 1000)}`,
          "check the unit with systemctl status, stop it by hand, then send disk.wipe again; the wipe is not started",
        ),
      );
  }

  yield* markWiped;
  const sealed = yield* listIfPresent(SEALED_DIR);
  const keys = [
    TPM_KEY_FILE,
    PASSPHRASE_FILE,
    ...sealed.map((name) => pathOf.join(SEALED_DIR, name)),
  ];
  for (const key of keys) {
    if (yield* existsOrRefuse(key)) yield* overwriteWithZeros(key);
  }

  const mapperName = yield* stateMapper;
  const mapper = `/dev/mapper/${mapperName}`;
  if (yield* existsOrRefuse(mapper)) {
    const mounted = yield* runner.run(["mountpoint", "-q", SEALED_DIR]);
    if (mounted.exitCode === 0) {
      const unmounted = yield* runner.run(["umount", SEALED_DIR]);
      if (unmounted.exitCode !== 0)
        return yield* Effect.fail(
          refuse(
            `umount ${SEALED_DIR} exited ${unmounted.exitCode}: ${unmounted.output.slice(0, 1000)}`,
            "stop the processes that use the sealed directory, then send disk.wipe again",
          ),
        );
    }
    const closed = yield* runner.run(["cryptsetup", "close", mapperName]);
    if (closed.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `cryptsetup close ${mapperName} exited ${closed.exitCode}: ${closed.output.slice(0, 1000)}`,
          "stop the processes that use the state volume, then send disk.wipe again",
        ),
      );
  }

  if (yield* existsOrRefuse(STATE_VOLUME_FILE)) {
    const loops = yield* runner.run(["losetup", "-j", STATE_VOLUME_FILE, "-n", "-O", "NAME"]);
    if (loops.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `losetup could not list the loop devices of ${STATE_VOLUME_FILE}: ${loops.output.slice(0, 1000)}`,
          "check that losetup runs on this VM as root, then send disk.wipe again",
        ),
      );
    for (const device of loops.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => LOOP_DEVICE.test(line))) {
      const detached = yield* runner.run(["losetup", "--detach", device]);
      if (detached.exitCode !== 0)
        return yield* Effect.fail(
          refuse(
            `losetup --detach ${device} exited ${detached.exitCode}: ${detached.output.slice(0, 1000)}`,
            "detach the loop device by hand (losetup --detach), then send disk.wipe again",
          ),
        );
    }
    // --batch-mode: no prompt. Clears the keyslots of this file only (see step 4 above).
    const erased = yield* runner.run([
      "cryptsetup",
      "luksErase",
      "--batch-mode",
      STATE_VOLUME_FILE,
    ]);
    if (erased.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `cryptsetup luksErase ${STATE_VOLUME_FILE} exited ${erased.exitCode}: ${erased.output.slice(0, 1000)}`,
          "check that the volume is not in use and that cryptsetup runs on this VM, then send disk.wipe again",
        ),
      );
  }

  const removeState = (target: string) =>
    fs
      .remove(target, { recursive: true, force: true })
      .pipe(
        Effect.mapError((error) =>
          refuse(
            `${target} could not be removed: ${message(error)}`,
            "check that agent-exec, running as root, can remove the path; the wipe is not complete",
          ),
        ),
      );
  const [, edgeDir, agentNetDir] = STATE_DIRS;
  yield* removeState(TPM_KEY_FILE);
  yield* removeState(PASSPHRASE_FILE);
  yield* removeState(STATE_VOLUME_FILE);
  yield* removeState(SEALED_DIR);
  yield* removeState(edgeDir);
  // The certificate pairs Caddy serves, with their private keys (bug wipe-keeps-edge-keys); tmpfiles recreates the directory.
  yield* removeState(EDGE_CERT_DIR);
  // Replica secrets in /run/scalia/secrets are removed with the rest of the state: a later quadlet.apply could mount them.
  yield* removeState(SECRETS_ROOT);
  for (const name of units) yield* removeState(`${QUADLET_DIR}/${name}${SUFFIX}`);
  if (units.length > 0) {
    const reloaded = yield* runner.run(["systemctl", "daemon-reload"]);
    if (reloaded.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          `systemctl daemon-reload exited ${reloaded.exitCode}: ${reloaded.output.slice(0, 1000)}`,
          "run systemctl daemon-reload by hand so systemd drops the removed replica units, then send disk.wipe again",
        ),
      );
  }
  yield* removeState(IDENTITY_PATH);
  // agent-net's state goes entry by entry, except the marker (the one file the wipe keeps, see markWiped).
  for (const name of yield* listIfPresent(AGENT_STATE_DIR))
    if (name !== VAULT_MARKER_FILE) yield* removeState(pathOf.join(AGENT_STATE_DIR, name));
  for (const name of yield* listIfPresent(agentNetDir)) {
    const target = pathOf.join(agentNetDir, name);
    if (target !== AGENT_STATE_DIR) yield* removeState(target);
  }
});
