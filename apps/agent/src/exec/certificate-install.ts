// Certificate install on an edge (ADR-010, ADR-025). The panel seals a host's certificate and key to this edge's delivery key
// (installOnEdges, one bundle per edge). The agent opens the bundle with the primitive secret delivery uses (openDelivery in
// @scalia/delivery), checks the certificate parses and the key belongs to it (openssl, argv only), writes both as 0440
// root:caddy files under EDGE_CERT_DIR (0750 root:caddy), and reloads Caddy. A reload that Caddy refuses puts the previous files back, so the running
// edge and the next boot read the same pair. The key and the certificate never reach argv, a refusal or a log.

import type { CertificateInstallOperation } from "@scalia/contracts";
import { certificateFileBase, EDGE_CERT_DIR, ValidationError } from "@scalia/contracts";
import { openDelivery } from "@scalia/delivery";
import { Effect, FileSystem, Path, Predicate, Schema } from "effect";
import { CADDY_CONFIG_PATH, caddyReloadArgv } from "@/exec/caddy";
import { CommandRunner } from "@/exec/command";
import { DELIVERY_KEY_NAME, provisionKeyPair } from "@/exec/keys";
import { SealVault } from "@/exec/seal";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type CertificateRefusal = Refusal<
  "delivery-key" | "decrypt" | "certificate" | "files" | "caddy"
>;

// The directory and the file base of a pair are defined once in @scalia/contracts (EDGE_CERT_DIR, certificateFileBase): the
// panel names the same paths in the config's load_files. The directory is its own, so the caddy user can reach it and
// scalia-agent-exec's state stays 0700 (ADR-025, FR-064).
// The caddy user (scalia-caddy.service) reads the pair when Caddy loads it, so the directory and the files belong to the caddy
// group and to root, and no one else reads them. The key is never world-readable. The group is declared in sysusers.d
// (packaging/agent/sysusers.d/scalia-agent.conf) and looked up by name here.
export const CADDY_GROUP = "caddy";
const CERT_DIR_MODE = 0o750;
const CERT_FILE_MODE = 0o440;
// Staging for openssl: a 0700 directory in tmpfs with 0600 files, removed on every exit. Only the certificate and the key
// of this one install are in it.
const STAGE_DIR = "/run/scalia/certificate";

const refuse = (kind: CertificateRefusal["kind"], cause: string, fix: string): CertificateRefusal =>
  fail(kind, cause, fix).error;

// The decrypted items, decoded at the boundary: openDelivery parses the JSON the panel sealed but does not check its shape.
const Delivered = Schema.Struct({ name: Schema.String, version: Schema.Int, value: Schema.String });
const DeliveredItems = Schema.Array(Delivered);

// openDelivery is the WebCrypto Promise secret delivery uses (secrets.ts openForVm). It is the boundary this code does not
// own; the Effect around it does the rest. The error text of a bundle that does not open is the validation cause (no value),
// and any other error is named by its kind, never its message, because a parse error can quote the bytes it failed on.
const openBundle = (
  host: string,
  privateKey: CryptoKey,
  bundle: CertificateInstallOperation["bundle"],
  version: number,
): Effect.Effect<ReadonlyArray<typeof Delivered.Type>, CertificateRefusal> =>
  Effect.tryPromise({
    try: () => openDelivery(privateKey, bundle),
    catch: (error): CertificateRefusal =>
      error instanceof ValidationError
        ? refuse("decrypt", error.cause, error.fix)
        : refuse(
            "decrypt",
            `the certificate bundle for ${host} at version ${version} could not be opened (${Predicate.isError(error) ? error.name : "unknown error"})`,
            "request the certificate install again from the panel",
          ),
  }).pipe(
    Effect.flatMap((items) =>
      Effect.try({
        try: () => Schema.decodeUnknownSync(DeliveredItems)(items),
        catch: () =>
          refuse(
            "decrypt",
            `a value in the bundle for ${host} is not a delivered name, version and value`,
            "request the certificate install again from the panel",
          ),
      }),
    ),
  );

// The certificate and key of the host at this version. Both must be present and carry the version the operation names.
const pickPair = (
  items: ReadonlyArray<typeof Delivered.Type>,
  host: string,
  version: number,
): Effect.Effect<{ readonly certificate: string; readonly key: string }, CertificateRefusal> => {
  const certificate = items.find((item) => item.name === `tls-cert:${host}`);
  const key = items.find((item) => item.name === `tls-key:${host}`);
  if (
    certificate === undefined ||
    key === undefined ||
    certificate.version !== version ||
    key.version !== version
  )
    return Effect.fail(
      refuse(
        "certificate",
        `the bundle does not carry tls-cert:${host} and tls-key:${host} at version ${version}`,
        "the panel sends one certificate and its key per host, at the version it names; renew the certificate and install it again",
      ),
    );
  return Effect.succeed({ certificate: certificate.value, key: key.value });
};

// Stages the pair in a 0700 directory as 0600 files and runs the check with their paths. The directory is removed on every
// exit, a failed check included, and a leftover of a crashed run is cleared first. The lock makes the directory this run's own.
const withStaged = <A>(
  pair: { readonly certificate: string; readonly key: string },
  check: (
    certificateFile: string,
    keyFile: string,
  ) => Effect.Effect<A, CertificateRefusal, CommandRunner>,
): Effect.Effect<A, CertificateRefusal, FileSystem.FileSystem | Path.Path | CommandRunner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const certificateFile = path.join(STAGE_DIR, "certificate.pem");
    const keyFile = path.join(STAGE_DIR, "key.pem");
    const staged = Effect.gen(function* () {
      yield* fs.remove(STAGE_DIR, { recursive: true, force: true }).pipe(Effect.ignore);
      yield* fs
        .makeDirectory(STAGE_DIR, { recursive: true, mode: 0o700 })
        .pipe(Effect.catch((error) => Effect.fail(filesRefusal(STAGE_DIR, error))));
      yield* fs
        .writeFileString(certificateFile, pair.certificate, { mode: 0o600 })
        .pipe(Effect.catch((error) => Effect.fail(filesRefusal(certificateFile, error))));
      yield* fs
        .writeFileString(keyFile, pair.key, { mode: 0o600 })
        .pipe(Effect.catch((error) => Effect.fail(filesRefusal(keyFile, error))));
      return yield* check(certificateFile, keyFile);
    });
    return yield* staged.pipe(
      Effect.ensuring(fs.remove(STAGE_DIR, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  });

const filesRefusal = (target: string, error: unknown): CertificateRefusal =>
  refuse(
    "files",
    `could not write ${target}: ${message(error)}`,
    "check that agent-exec, running as root, can write under /run and the Caddy state directory",
  );

// The checks, all on the staged files: the certificate parses (openssl x509), and the certificate's public key equals the
// public key of the private key. The output compared is public (a public key PEM), so it is never a secret.
const checkPair = (host: string, certificateFile: string, keyFile: string) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const parsed = yield* runner.run(["openssl", "x509", "-noout", "-in", certificateFile]);
    if (parsed.exitCode !== 0)
      return yield* Effect.fail(
        refuse(
          "certificate",
          `openssl could not read the certificate of ${host} as a PEM certificate (openssl exited ${parsed.exitCode})`,
          "the panel sends the certificate issued for this host; renew it and install it again",
        ),
      );
    const certificateKey = yield* runner.runStreams([
      "openssl",
      "x509",
      "-noout",
      "-pubkey",
      "-in",
      certificateFile,
    ]);
    const privateKey = yield* runner.runStreams(["openssl", "pkey", "-pubout", "-in", keyFile]);
    const matches =
      certificateKey.exitCode === 0 &&
      privateKey.exitCode === 0 &&
      certificateKey.stdout.trim() === privateKey.stdout.trim();
    if (!matches)
      return yield* Effect.fail(
        refuse(
          "certificate",
          `the key sent for ${host} is not a private key of its certificate`,
          "send the key generated with this certificate; renew the certificate and install it again",
        ),
      );
  });

// Writes one file 0400 root-only: the content lands in a 0400 temp file that is renamed over the target, so the target is
// never half written. The mode applies only when a file is created, so the temp file is removed first.
// The owner and group are set on the temp file before the rename, so the target never shows the wrong ones. The chmod is
// explicit because the mode of a created file is masked by the umask (0440 under umask 077 would be 0400).
const writeCaddyFile = (fs: FileSystem.FileSystem, target: string, contents: string, gid: number) =>
  Effect.gen(function* () {
    const temp = `${target}.tmp`;
    yield* fs.remove(temp, { force: true });
    yield* fs.writeFileString(temp, contents, { mode: CERT_FILE_MODE });
    yield* fs.chown(temp, 0, gid);
    yield* fs.chmod(temp, CERT_FILE_MODE);
    yield* fs.rename(temp, target);
  });

// The gid of the caddy group, looked up by name with argv only. A group that is not on this VM refuses before anything is
// written: without it the caddy user cannot read the pair, and Caddy would refuse the next load.
const caddyGroupId = Effect.gen(function* () {
  const runner = yield* CommandRunner;
  const lookup = yield* runner.run(["getent", "group", CADDY_GROUP]);
  // getent prints name:password:gid:members; the gid is the third field.
  const gid = lookup.exitCode === 0 ? Number(lookup.output.trim().split(":")[2]) : Number.NaN;
  if (!Number.isInteger(gid))
    return yield* Effect.fail(
      refuse(
        "files",
        `the ${CADDY_GROUP} group does not exist on this VM, so the caddy user cannot read the certificate files`,
        "the image declares it in sysusers.d (packaging/agent/sysusers.d/scalia-agent.conf): run systemd-sysusers as root or reboot the image, then install the certificate again",
      ),
    );
  return gid;
});

// The previous file, or undefined when the target does not exist yet.
const readPrevious = (fs: FileSystem.FileSystem, target: string) =>
  fs.readFileString(target).pipe(
    Effect.map((text): string | undefined => text),
    Effect.catch(() => Effect.succeed<string | undefined>(undefined)),
  );

// Puts one target back as it was before the install: its previous contents, or no file when there was none.
const restoreOne = (
  fs: FileSystem.FileSystem,
  target: string,
  previous: string | undefined,
  gid: number,
) =>
  (previous === undefined
    ? fs.remove(target, { force: true })
    : writeCaddyFile(fs, target, previous, gid)
  ).pipe(Effect.ignore);

// Writes the pair into EDGE_CERT_DIR and reloads Caddy. Any failure after the first write puts the previous pair back (the
// tapError below), so a refused install leaves the files Caddy is running on, and the next boot reads the same ones.
const commitPair = (
  host: string,
  pair: { readonly certificate: string; readonly key: string },
): Effect.Effect<void, CertificateRefusal, FileSystem.FileSystem | Path.Path | CommandRunner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* CommandRunner;
    const gid = yield* caddyGroupId;
    const base = path.join(EDGE_CERT_DIR, certificateFileBase(host));
    const certificateFile = `${base}.crt`;
    const keyFile = `${base}.key`;
    const previousCertificate = yield* readPrevious(fs, certificateFile);
    const previousKey = yield* readPrevious(fs, keyFile);
    const restore = Effect.all(
      [
        restoreOne(fs, certificateFile, previousCertificate, gid),
        restoreOne(fs, keyFile, previousKey, gid),
      ],
      { discard: true },
    );
    yield* Effect.gen(function* () {
      // The mode and group are set again on each install: a directory made before this rule had 0700 root.
      yield* fs
        .makeDirectory(EDGE_CERT_DIR, { recursive: true, mode: CERT_DIR_MODE })
        .pipe(
          Effect.catch((error) =>
            Effect.fail(
              refuse(
                "files",
                `could not create ${EDGE_CERT_DIR}: ${message(error)}`,
                "check that agent-exec, running as root, can write under the Caddy state directory",
              ),
            ),
          ),
        );
      yield* fs.chown(EDGE_CERT_DIR, 0, gid).pipe(
        Effect.andThen(fs.chmod(EDGE_CERT_DIR, CERT_DIR_MODE)),
        Effect.catch((error) => Effect.fail(filesRefusal(EDGE_CERT_DIR, error))),
      );
      yield* writeCaddyFile(fs, certificateFile, pair.certificate, gid).pipe(
        Effect.catch((error) => Effect.fail(filesRefusal(certificateFile, error))),
      );
      yield* writeCaddyFile(fs, keyFile, pair.key, gid).pipe(
        Effect.catch((error) => Effect.fail(filesRefusal(keyFile, error))),
      );
      const reload = yield* runner.run(caddyReloadArgv(CADDY_CONFIG_PATH));
      if (reload.exitCode !== 0)
        return yield* Effect.fail(
          refuse(
            "caddy",
            `caddy refused the certificate of ${host} and kept the running one: ${reload.output.slice(0, 500)}`,
            "fix the certificate the panel sent, then install it again; the previous files are back in place",
          ),
        );
    }).pipe(Effect.tapError(() => restore));
  });

// Installs one certificate on this edge: opens the bundle with the delivery key, checks the pair, writes it and reloads Caddy.
// Every refusal names its cause and fix; none carries the certificate or the key. The exec lock is held by the caller.
export const installCertificate = (
  op: CertificateInstallOperation,
): Effect.Effect<
  void,
  CertificateRefusal,
  SealVault | CommandRunner | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const vault = yield* SealVault;
    const present = yield* vault
      .exists(DELIVERY_KEY_NAME)
      .pipe(Effect.mapError((error) => refuse("delivery-key", error.cause, error.fix)));
    if (!present)
      return yield* Effect.fail(
        refuse(
          "delivery-key",
          `this VM has no sealed ${DELIVERY_KEY_NAME}, so a certificate sealed for it cannot be opened`,
          "the VM has no keys until agent-net registers it (set SCALIA_REGISTRATION_TOKEN); register, then install the certificate again",
        ),
      );
    // The key exists (checked above), so provisionKeyPair only opens it and never makes a new one.
    const keys = yield* provisionKeyPair(DELIVERY_KEY_NAME, "ECDH").pipe(
      Effect.mapError((error) => refuse("delivery-key", error.cause, error.fix)),
    );
    const items = yield* openBundle(op.host, keys.privateKey, op.bundle, op.version);
    const pair = yield* pickPair(items, op.host, op.version);
    yield* withStaged(pair, (certificateFile, keyFile) =>
      checkPair(op.host, certificateFile, keyFile),
    );
    yield* commitPair(op.host, pair);
  });
