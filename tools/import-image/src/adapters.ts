// The real ports: crane (registry), trivy (scan), syft (SBOM) and cosign (signature and verification). Each command is an
// argv array and no shell runs. Every child gets an explicit working directory and an explicit environment: nothing is
// inherited, so a secret reaches only the tool that needs it (findings 1 and 3). The argv builders and parsers are pure,
// so the tests check them without the tools.
//
// Promise at the process boundary: this tool is a standalone script with no Effect layer (tools/ is not apps/api or
// apps/agent, where AGENTS.md requires Effect). The one spawn, runArgv, is the only boundary; see docs/operations/ci.md.
import { mkdir } from "node:fs/promises";
import type { Finding, Ports, ScanReport, Severity } from "@/pipeline";

export type RunOptions = {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  // Carries a secret that must not appear in argv (the registry password).
  readonly stdin?: string | undefined;
};
export type RunOutput = { readonly code: number; readonly stdout: string; readonly stderr: string };
export type Runner = (argv: readonly string[], options: RunOptions) => Promise<RunOutput>;

// Spawns argv directly, in the given directory, with exactly the given environment.
export const runArgv: Runner = async (argv, options) => {
  const proc = Bun.spawn([...argv], {
    cwd: options.cwd,
    env: { ...options.env },
    stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

// The per-run directory on the runner, outside the checkout. cwd/ stays empty: every tool runs there, so no file of the
// checkout can be read as a config or an ignore list. home/ is HOME for every tool. docker/ holds the registry login
// only (DOCKER_CONFIG), so the scanners never see it. syft.yaml is an empty config that --config names explicitly.
const layout = (root: string) => ({
  cwd: `${root}/cwd`,
  home: `${root}/home`,
  tmp: `${root}/tmp`,
  docker: `${root}/docker`,
  syftConfig: `${root}/syft.yaml`,
  publicKey: `${root}/cosign.pub`,
});

export const prepareWorkspace = async (root: string): Promise<void> => {
  const dirs = layout(root);
  await mkdir(dirs.cwd, { recursive: true });
  await mkdir(dirs.home, { recursive: true });
  await mkdir(dirs.tmp, { recursive: true });
  await Bun.write(dirs.syftConfig, "{}\n");
};

// The trusted key copy: the checked bytes of images/cosign.pub, written once into the run directory and verified from there.
export const trustedKeyPath = (root: string): string => layout(root).publicKey;

// Only these variables pass from the job into a tool, and only the network ones. Everything else is dropped.
const PASSED = [
  "PATH",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
];

const baseEnv = (root: string): Record<string, string> => {
  const env: Record<string, string> = { HOME: layout(root).home, TMPDIR: layout(root).tmp };
  for (const name of PASSED) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
};

// Scanners and reads of public source images: no registry login and no signing key.
const readEnv = (root: string): Record<string, string> => baseEnv(root);
// Copy, target check, verification and login: the registry login, no key.
const registryEnv = (root: string): Record<string, string> => ({
  ...baseEnv(root),
  DOCKER_CONFIG: layout(root).docker,
});
// Signing only: the key and its password, in this environment and no other.
const signEnv = (root: string, signing: Signing): Record<string, string> => ({
  ...registryEnv(root),
  COSIGN_PRIVATE_KEY: signing.privateKey,
  COSIGN_PASSWORD: signing.password,
  COSIGN_EXPERIMENTAL: "1",
});

export type Signing = { readonly privateKey: string; readonly password: string };
export type RegistryLogin = {
  readonly host: string;
  readonly username: string;
  readonly password: string;
};

export type PortConfig = {
  readonly root: string;
  readonly sbomDir: string;
  // Absent in scan-only runs; the sign port then refuses.
  readonly signing?: Signing | undefined;
  // Absent in scan-only runs; the login port then refuses. The password reaches crane through stdin only.
  readonly registry?: RegistryLogin | undefined;
  // Every secret value the run holds. Error text is scrubbed of them before it is returned.
  readonly secrets: ReadonlyArray<string>;
};

const scrubber =
  (secrets: ReadonlyArray<string>) =>
  (text: string): string =>
    secrets.reduce(
      (out, secret) => (secret.length >= 4 ? out.split(secret).join("[redacted]") : out),
      text,
    );

// The registry's "no such tag or repository" answers. Only these mean the target is absent; any other failure means
// the check could not tell, and the import refuses.
const ABSENT = /MANIFEST_UNKNOWN|NAME_UNKNOWN/;

export const resolveArgs = (reference: string): string[] => ["crane", "digest", reference];
export const manifestArgs = (reference: string): string[] => ["crane", "manifest", reference];
export const copyArgs = (source: string, target: string): string[] => [
  "crane",
  "copy",
  source,
  target,
];
export const loginArgs = (host: string, username: string): string[] => [
  "crane",
  "auth",
  "login",
  host,
  "--username",
  username,
  "--password-stdin",
];
// The registry scheme makes syft read the image from the registry, never from a local daemon. --config names an
// existing file, so syft does not read a .syft.yaml from the working directory (an absent path is a fatal error).
export const sbomArgs = (digestRef: string, outFile: string, configFile: string): string[] => [
  "syft",
  `registry:${digestRef}`,
  "-o",
  `spdx-json=${outFile}`,
  "-q",
  "--config",
  configFile,
];
// Trivy's database is pinned to the Aqua repositories (finding 7). The schema suffix is the one trivy 0.76.2 reads; the
// database itself changes daily, so it is not pinned by digest.
export const TRIVY_DB = "ghcr.io/aquasecurity/trivy-db:2";
export const TRIVY_JAVA_DB = "ghcr.io/aquasecurity/trivy-java-db:1";
// --image-src remote: trivy reads the registry, not a local daemon. The findings go to stdout as JSON.
// --list-all-pkgs keeps the package list in the report, so an empty scan can be seen. The empty --ignorefile and
// --config values turn off the loading of .trivyignore and trivy.yaml: a path that does not exist is a fatal error in
// trivy, and the empty value is trivy's documented switch. Without it, a file in the checkout could hide findings.
export const scanArgs = (digestRef: string): string[] => [
  "trivy",
  "image",
  "--image-src",
  "remote",
  "--format",
  "json",
  "--scanners",
  "vuln",
  "--list-all-pkgs",
  "--quiet",
  "--skip-version-check",
  "--exit-code",
  "0",
  "--ignorefile",
  "",
  "--config",
  "",
  "--db-repository",
  TRIVY_DB,
  "--java-db-repository",
  TRIVY_JAVA_DB,
  digestRef,
];
// The same flags as postgres-image.yml: the signature is stored as an OCI referrer and never goes to a transparency log.
export const signArgs = (digestRef: string): string[] => [
  "cosign",
  "sign",
  "--yes",
  "--key",
  "env://COSIGN_PRIVATE_KEY",
  "--tlog-upload=false",
  "--use-signing-config=false",
  "--registry-referrers-mode",
  "oci-1-1",
  digestRef,
];
export const verifyArgs = (digestRef: string, keyFile: string): string[] => [
  "cosign",
  "verify",
  "--key",
  keyFile,
  "--insecure-ignore-tlog=true",
  digestRef,
];

const DIGEST_OUTPUT = /^sha256:[a-f0-9]{64}$/;
export const parseDigest = (stdout: string): string => {
  const digest = stdout.trim();
  if (!DIGEST_OUTPUT.test(digest))
    throw new Error(`the registry did not return a digest: "${digest}"`);
  return digest;
};

// Media types of a multi-platform image (finding 5).
const INDEX_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
]);
// An index lists manifests. When the media type is missing or unknown, a list of manifests still counts as an index:
// the answer errs towards refusing.
export const parseIsIndex = (stdout: string): boolean => {
  const manifest: unknown = JSON.parse(stdout);
  if (typeof manifest !== "object" || manifest === null)
    throw new Error("the registry manifest is not an object");
  const mediaType = "mediaType" in manifest ? String(manifest.mediaType) : "";
  if (INDEX_TYPES.has(mediaType) || ("manifests" in manifest && Array.isArray(manifest.manifests)))
    return true;
  if ("config" in manifest) return false;
  throw new Error("cannot tell whether the manifest is an image or an image index");
};

const SEVERITIES: ReadonlySet<string> = new Set(["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"]);

// The number of packages one result lists. A result with no Packages list adds none.
const packagesIn = (result: unknown): number => {
  if (typeof result !== "object" || result === null)
    throw new Error("a scanner result is not an object");
  if (!("Packages" in result) || result.Packages == null) return 0;
  if (!Array.isArray(result.Packages)) throw new Error("a scanner result has no package list");
  return result.Packages.length;
};

// Reads trivy's JSON. Each vulnerability carries a severity and a fixed version when a patch exists. The shape is
// checked here, at the boundary; anything else is an error, so an unreadable report never reads as "no findings".
export const parseTrivyReport = (stdout: string): ScanReport => {
  const report: unknown = JSON.parse(stdout);
  if (typeof report !== "object" || report === null || !("Results" in report))
    throw new Error("the scanner report has no Results list");
  const results = report.Results;
  // A report with no results is an empty list with no packages; the policy refuses that (see pipeline.ts).
  if (results === null || results === undefined) return { findings: [], packages: 0 };
  if (!Array.isArray(results)) throw new Error("the scanner report Results is not a list");
  const packages = results.reduce(
    (total: number, result: unknown) => total + packagesIn(result),
    0,
  );
  const findings = results.flatMap((result: unknown): Finding[] => {
    // The guard is repeated here for the type; packagesIn already refused anything else.
    if (typeof result !== "object" || result === null)
      throw new Error("a scanner result is not an object");
    if (!("Vulnerabilities" in result) || result.Vulnerabilities == null) return [];
    const vulnerabilities = result.Vulnerabilities;
    if (!Array.isArray(vulnerabilities))
      throw new Error("a scanner result has no vulnerability list");
    return vulnerabilities.map((vulnerability: unknown): Finding => {
      if (typeof vulnerability !== "object" || vulnerability === null)
        throw new Error("a vulnerability is not an object");
      const id =
        "VulnerabilityID" in vulnerability ? String(vulnerability.VulnerabilityID) : "unknown";
      const raw =
        "Severity" in vulnerability ? String(vulnerability.Severity).toUpperCase() : "UNKNOWN";
      // The cast is safe: the value is one of SEVERITIES, which holds exactly the Severity members.
      const severity: Severity = SEVERITIES.has(raw) ? (raw as Severity) : "UNKNOWN";
      const fixed =
        "FixedVersion" in vulnerability && String(vulnerability.FixedVersion ?? "") !== "";
      return { id, severity, fixed };
    });
  });
  return { findings, packages };
};

// Writes the registry login into the run's docker config. The password goes through stdin, never argv.
export const loginRegistry = async (
  root: string,
  host: string,
  username: string,
  password: string,
  run: Runner = runArgv,
): Promise<void> => {
  const output = await run(loginArgs(host, username), {
    cwd: layout(root).cwd,
    env: registryEnv(root),
    stdin: password,
  });
  if (output.code !== 0) throw new Error(`registry login to ${host} failed (exit ${output.code})`);
};

// The real ports. The SBOM directory is the only other local state; the registry login and the signing key are the
// run's own (the run directory and PortConfig), never an argument.
export const realPorts = (config: PortConfig, run: Runner = runArgv): Ports => {
  const root = config.root;
  const cwd = layout(root).cwd;
  const scrub = scrubber(config.secrets);
  const exec = async (argv: readonly string[], env: Record<string, string>, stdin?: string) => {
    const output = await run(argv, { cwd, env, stdin });
    if (output.code !== 0)
      throw new Error(
        `${argv[0]} exited ${output.code}: ${scrub(output.stderr.trim()).slice(0, 500)}`,
      );
    return output.stdout;
  };
  return {
    login: async () => {
      if (config.registry === undefined) throw new Error("no registry login is set for this run");
      const { host, username, password } = config.registry;
      await loginRegistry(root, host, username, password, run);
    },
    resolveDigest: async (reference) =>
      parseDigest(await exec(resolveArgs(reference), readEnv(root))),
    isIndex: async (digestRef) => parseIsIndex(await exec(manifestArgs(digestRef), readEnv(root))),
    scan: async (digestRef) => parseTrivyReport(await exec(scanArgs(digestRef), readEnv(root))),
    sbom: async (digestRef) => {
      // The hex after the last colon: the digest is the only colon-free suffix of the reference.
      const hex = digestRef.slice(digestRef.lastIndexOf(":") + 1);
      const outFile = `${config.sbomDir}/sbom-${hex}.spdx.json`;
      await exec(sbomArgs(digestRef, outFile, layout(root).syftConfig), readEnv(root));
      return outFile;
    },
    targetDigest: async (targetRef) => {
      const output = await run(resolveArgs(targetRef), { cwd, env: registryEnv(root) });
      if (output.code === 0) return parseDigest(output.stdout);
      if (ABSENT.test(output.stderr)) return undefined;
      throw new Error(
        `crane digest ${targetRef} exited ${output.code}: ${scrub(output.stderr.trim()).slice(0, 500)}`,
      );
    },
    copy: async (digestRef, targetRef) => {
      await exec(copyArgs(digestRef, targetRef), registryEnv(root));
      return parseDigest(await exec(resolveArgs(targetRef), registryEnv(root)));
    },
    sign: async (targetDigestRef) => {
      if (config.signing === undefined) throw new Error("no signing key is set for this run");
      await exec(signArgs(targetDigestRef), signEnv(root, config.signing));
    },
    verify: async (targetDigestRef) => {
      await exec(verifyArgs(targetDigestRef, layout(root).publicKey), registryEnv(root));
    },
  };
};
