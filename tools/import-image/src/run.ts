// The order of one import run (T092). main.ts reads the environment and the disk and passes the real effects in
// through RunDeps; the order lives here, so the tests can record it with fakes.
//   scan only: the gate (resolve, index, scan, policy). No key, no login, nothing is written to a registry.
//   import:    the key check (fingerprint) -> trust the key copy -> importImage (gate, SBOM, registry login, target
//              check, copy, sign, verify). The login is after the gate: a refused scan never logs in.
import type { RegistryLogin, Signing } from "@/adapters";
import {
  type ImportResult,
  importImage,
  type Ports,
  type Refused,
  refused,
  type ScanResult,
  scanImage,
} from "@/pipeline";
import { checkPublicKey } from "@/signing";

export type RunOptions = {
  readonly reference: string;
  readonly target: string;
  readonly scanOnly: boolean;
};

// The variables the run reads. The CLI passes process.env; the tests pass a plain object.
export type RunEnv = Readonly<Record<string, string | undefined>>;

export type PortsConfig = {
  readonly signing?: Signing | undefined;
  readonly registry?: RegistryLogin | undefined;
  // Every secret value the run holds, so the ports can scrub them from error text.
  readonly secrets: ReadonlyArray<string>;
};

export type RunDeps = {
  readonly ports: (config: PortsConfig) => Ports;
  // The bytes of images/cosign.pub, or undefined when the file does not exist.
  readonly readPublicKey: () => Promise<Uint8Array | undefined>;
  // Copies the checked key into the run directory; the signature is verified from that copy.
  readonly trustKey: (bytes: Uint8Array) => Promise<void>;
  // The fingerprint the key must have. null until the key ceremony: every signing run is then refused.
  readonly expectedKey: string | null;
};

export type RunOutcome = ScanResult | ImportResult | Refused;

// The signing preparation, in this order: the key file exists, its fingerprint is the expected one, the checked key
// is copied into the run directory, the registry credentials are set. No registry is contacted here: the login is a
// port that importImage calls after the gate. Returns the refusal, or undefined when the run may go on.
const prepareSigning = async (env: RunEnv, deps: RunDeps): Promise<Refused | undefined> => {
  const bytes = await deps.readPublicKey();
  if (bytes === undefined)
    return refused(
      "sign",
      "images/cosign.pub does not exist",
      "run the key ceremony and commit the public key (docs/operations/ci.md)",
    );
  const check = checkPublicKey(bytes, deps.expectedKey);
  if (!check.ok) return refused("sign", check.cause, check.fix);
  await deps.trustKey(bytes);

  if (!env.ZOT_USERNAME || !env.ZOT_PASSWORD)
    return refused(
      "copy",
      "ZOT_USERNAME and ZOT_PASSWORD must be set",
      "run the job in the image-signing environment, where the registry login is set",
    );
  return undefined;
};

const secretsOf = (env: RunEnv): string[] =>
  [env.ZOT_PASSWORD, env.COSIGN_PRIVATE_KEY, env.COSIGN_PASSWORD].filter(
    (value): value is string => value !== undefined && value !== "",
  );

export const runImport = async (
  options: RunOptions,
  env: RunEnv,
  deps: RunDeps,
): Promise<RunOutcome> => {
  const host = options.target.split("/")[0] ?? "";
  const secrets = secretsOf(env);

  // The scan job: no key is read, so a run without one is fine here.
  if (options.scanOnly)
    return scanImage({
      reference: options.reference,
      target: options.target,
      ports: deps.ports({ secrets }),
    });

  const privateKey = env.COSIGN_PRIVATE_KEY ?? "";
  if (privateKey === "")
    return refused(
      "sign",
      "COSIGN_PRIVATE_KEY must be set",
      "run the job in the image-signing environment, where the signing key is set",
    );
  const refusal = await prepareSigning(env, deps);
  if (refusal !== undefined) return refusal;

  const signing: Signing = { privateKey, password: env.COSIGN_PASSWORD ?? "" };
  // prepareSigning refused unless both are set, so the empty fallback is never used.
  const registry: RegistryLogin = {
    host,
    username: env.ZOT_USERNAME ?? "",
    password: env.ZOT_PASSWORD ?? "",
  };
  return importImage({
    reference: options.reference,
    target: options.target,
    ports: deps.ports({ signing, registry, secrets }),
  });
};
