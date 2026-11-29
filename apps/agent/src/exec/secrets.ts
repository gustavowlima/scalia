// Secret delivery on the VM (T056, ADR-013 as revised by ADR-019). The panel seals each delivery to this VM's key; the
// agent opens it here, keeps one sealed copy of every unit's secrets so the VM restarts without the panel, and writes
// each unit's values as files under /run/secrets/<unit> (tmpfs). The Quadlet unit bind-mounts that directory read-only.
// The values exist in memory, in tmpfs and in the sealed copy, never in a log or a response.

import { SECRETS_ROOT, ValidationError } from "@scalia/contracts";
import type { DeliveredSecret, DeliveryBundle } from "@scalia/delivery";
import { openDelivery } from "@scalia/delivery";
import { SecretName } from "@scalia/domain";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Path, Schema } from "effect";
import { MIN_EXACT_SECRET_LENGTH, Redactor } from "@/exec/redact";
import { SealVault, undecodedCause } from "@/exec/seal";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type SecretsRefusal = Refusal<"delivery-refused" | "vault" | "files">;

// The vault entry that holds every unit's secrets. One entry means one write per delivery.
const INDEX_NAME = "secrets";
const UNIT = /^[a-z0-9][a-z0-9-]{0,62}$/;

const refuse = (kind: SecretsRefusal["kind"], cause: string, fix: string): SecretsRefusal =>
  fail(kind, cause, fix).error;

// The stored shape, decoded at the boundary (the sealed copy is read back from disk).
const StoredSecret = Schema.Struct({
  name: SecretName,
  version: Schema.Int,
  value: Schema.String,
});
const StoredUnit = Schema.Struct({
  uid: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4294967294 })),
  secrets: Schema.Array(StoredSecret),
});
const StoredIndex = Schema.Record(Schema.String, StoredUnit);
type StoredIndex = typeof StoredIndex.Type;

// The VM side of the delivery protocol. A wrong key or any altered byte is refused with a ValidationError.
// Promise is the boundary here: openDelivery is a WebCrypto Promise in @scalia/delivery, which this code does not own.
// The values exist only in the returned array.
export const openForVm = (
  vmPrivateKey: CryptoKey,
  bundle: DeliveryBundle,
): Promise<ReadonlyArray<DeliveredSecret>> => openDelivery(vmPrivateKey, bundle);

// Exact values to redact from log lines. Same rule as redact(): values shorter than
// MIN_EXACT_SECRET_LENGTH are not matched. redact() removes duplicates and sorts longest first.
export const redactionListFor = (secrets: ReadonlyArray<DeliveredSecret>): ReadonlyArray<string> =>
  secrets.map((secret) => secret.value).filter((value) => value.length >= MIN_EXACT_SECRET_LENGTH);

// The names of the secrets too short to hide by exact match. A value under MIN_EXACT_SECRET_LENGTH cannot be redacted from log
// lines, so it is refused at delivery, and a copy sealed before that rule is recorded as unredactable at restore.
const shortNamesOf = (secrets: ReadonlyArray<DeliveredSecret>): ReadonlyArray<string> =>
  secrets
    .filter((secret) => secret.value.length < MIN_EXACT_SECRET_LENGTH)
    .map((secret) => secret.name);

// The index before any delivery: no unit has secrets yet.
const emptyIndex: StoredIndex = {};

const readIndex = Effect.gen(function* () {
  const vault = yield* SealVault;
  const present = yield* vault
    .exists(INDEX_NAME)
    .pipe(Effect.mapError((error) => refuse("vault", error.cause, error.fix)));
  if (!present) return emptyIndex;
  const text = yield* vault
    .open(INDEX_NAME)
    .pipe(Effect.mapError((error) => refuse("vault", error.cause, error.fix)));
  return yield* Effect.try({
    try: (): StoredIndex => Schema.decodeUnknownSync(StoredIndex)(JSON.parse(text)),
    catch: (error) =>
      refuse(
        "vault",
        undecodedCause(INDEX_NAME, error),
        "the sealed copy is damaged; deliver the secrets again from the panel",
      ),
  });
});

// Writes one unit's files in place: the directory is the bind-mount source, so it is never replaced, only refilled.
// Each file is created 0400 and owned by the replica's UID; a file no longer delivered is removed.
const writeMount = (
  unit: string,
  uid: number,
  secrets: ReadonlyArray<DeliveredSecret>,
): Effect.Effect<string, SecretsRefusal, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(SECRETS_ROOT, unit);
    // Every step of the write reports the same way: which path, why, and what to check.
    const step = <A>(run: Effect.Effect<A, PlatformError.PlatformError>, what: string) =>
      run.pipe(
        Effect.mapError((error) =>
          refuse(
            "files",
            `${what}: ${message(error)}`,
            "check that the agent runs as root and /run is writable",
          ),
        ),
      );
    yield* step(fs.makeDirectory(dir, { recursive: true }), `could not create ${dir}`);
    yield* step(fs.chown(dir, uid, uid), `could not give ${dir} to uid ${uid}`);
    for (const secret of secrets) {
      const file = path.join(dir, secret.name);
      // Created 0400 in one step, so the value is never readable by anyone else, not even for a moment.
      yield* step(
        fs.writeFileString(file, secret.value, { mode: 0o400 }),
        `could not write ${file}`,
      );
      yield* step(fs.chown(file, uid, uid), `could not give ${file} to uid ${uid}`);
    }
    const wanted = new Set(secrets.map((secret) => secret.name));
    const present = yield* step(fs.readDirectory(dir), `could not list ${dir}`);
    yield* Effect.forEach(
      present.filter((entry) => !wanted.has(entry)),
      (entry) =>
        step(fs.remove(path.join(dir, entry), { force: true }), `could not remove stale ${entry}`),
    );
    return dir;
  });

// Delivery (the panel's push): opens the bundle with the VM key, seals the unit's secrets into the index with one write,
// then refills the unit's directory. The values are made known to the redactor. Returns the directory to mount.
export const deliverSecrets = (
  unit: string,
  uid: number,
  bundle: DeliveryBundle,
  vmKey: CryptoKey,
): Effect.Effect<
  string,
  SecretsRefusal,
  SealVault | Redactor | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    if (!UNIT.test(unit))
      return yield* Effect.fail(
        refuse(
          "delivery-refused",
          `unit "${unit}" is not a unit name`,
          "use the replica's unit name",
        ),
      );
    if (!Number.isSafeInteger(uid) || uid < 1)
      return yield* Effect.fail(
        refuse(
          "delivery-refused",
          `uid ${uid} is not a non-root UID`,
          "run replicas as a UID of 1 or more",
        ),
      );
    const delivered = yield* Effect.tryPromise({
      try: () => openForVm(vmKey, bundle),
      catch: (error) =>
        refuse(
          "delivery-refused",
          error instanceof ValidationError ? error.cause : message(error),
          error instanceof ValidationError
            ? error.fix
            : "request the delivery again from the panel",
        ),
    });
    const invalid = delivered.find((secret) => !Schema.is(SecretName)(secret.name));
    if (invalid)
      return yield* Effect.fail(
        refuse(
          "delivery-refused",
          `secret name "${invalid.name}" is not a valid name`,
          "rename it in the panel to uppercase letters, digits and underscores",
        ),
      );

    // Refused before anything is sealed or written: a value this short would reach the panel's log lines unredacted.
    // Only the names go into the refusal, never the values.
    const tooShort = shortNamesOf(delivered);
    if (tooShort.length > 0)
      return yield* Effect.fail(
        refuse(
          "delivery-refused",
          `these secrets are shorter than ${MIN_EXACT_SECRET_LENGTH} characters, so their values cannot be hidden from log lines: ${tooShort.join(", ")}`,
          `lengthen them in the panel to at least ${MIN_EXACT_SECRET_LENGTH} characters and deliver again`,
        ),
      );

    const vault = yield* SealVault;
    const redactor = yield* Redactor;
    const index = yield* readIndex;
    const next: StoredIndex = { ...index, [unit]: { uid, secrets: delivered } };
    yield* vault
      .seal(INDEX_NAME, JSON.stringify(next))
      .pipe(Effect.mapError((error) => refuse("vault", error.cause, error.fix)));
    const dir = yield* writeMount(unit, uid, delivered);
    yield* redactor.remember(redactionListFor(delivered));
    return dir;
  });

// A unit leaves the VM (db.delete, spec database-delete): its entry leaves the sealed index, so a boot does not write its files
// again, and its directory is removed. A unit with no entry and no directory changes nothing.
export const forgetSecrets = (
  unit: string,
): Effect.Effect<void, SecretsRefusal, SealVault | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const index = yield* readIndex;
    if (unit in index) {
      const { [unit]: _gone, ...rest } = index;
      const vault = yield* SealVault;
      yield* vault
        .seal(INDEX_NAME, JSON.stringify(rest))
        .pipe(Effect.mapError((error) => refuse("vault", error.cause, error.fix)));
    }
    const fs = yield* FileSystem.FileSystem;
    yield* fs
      .remove(`${SECRETS_ROOT}/${unit}`, { recursive: true, force: true })
      .pipe(
        Effect.mapError((error) =>
          refuse(
            "files",
            `could not remove the secrets of ${unit}: ${message(error)}`,
            "check that the agent runs as root",
          ),
        ),
      );
  });

// Boot (before the panel is reachable): reads the sealed index and refills every unit's directory. Returns the
// directories. A unit whose sealed copy is damaged fails the whole restore, so the error names the cause.
export const restoreSecrets: Effect.Effect<
  ReadonlyArray<string>,
  SecretsRefusal,
  SealVault | Redactor | FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const redactor = yield* Redactor;
  const index = yield* readIndex;
  const dirs: string[] = [];
  for (const [unit, entry] of Object.entries(index)) {
    dirs.push(yield* writeMount(unit, entry.uid, entry.secrets));
    yield* redactor.remember(redactionListFor(entry.secrets));
    yield* redactor.rememberUnredactable(shortNamesOf(entry.secrets));
  }
  return dirs;
});
