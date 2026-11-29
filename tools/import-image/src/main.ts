// CLI of the import (T092). Usage:
//   bun run tools/import-image/src/main.ts <reference> --target <zot-host>/<org> [--scan-only | --sbom-dir <dir>]
// --scan-only resolves and scans the reference and stops: the scan job, which has no secret. Without it the import
// copies, signs and verifies: the signing job, which runs in the image-signing environment.
// Secrets come from the environment only: ZOT_USERNAME and ZOT_PASSWORD (the registry login; the password reaches crane
// through stdin), COSIGN_PRIVATE_KEY and COSIGN_PASSWORD (read by cosign through env://). None is an argument or is
// printed. The run directory under RUNNER_TEMP holds the login. It is removed when the run ends, and also when the
// process is stopped by SIGINT or SIGTERM (src/run-dir.ts). The order of the run is in src/run.ts.
import { tmpdir } from "node:os";
import { prepareWorkspace, realPorts, trustedKeyPath } from "@/adapters";
import { type RunDeps, type RunOptions, runImport } from "@/run";
import { createRunDir, onStopSignal, removeRunDirOrReport } from "@/run-dir";
import { EXPECTED_PUBLIC_KEY_SHA256 } from "@/signing";

// The public key as the repository holds it, relative to this file so the working directory does not matter.
const PUBLIC_KEY = `${import.meta.dir}/../../../images/cosign.pub`;

// A function declaration, so TypeScript narrows after a call: a never-returning arrow does not narrow.
function usage(cause: string): never {
  process.stderr.write(
    `import-image: ${cause}\nusage: <reference> --target <zot-host>/<org> [--scan-only | --sbom-dir <dir>]\n`,
  );
  process.exit(2);
}

const parseArgs = (
  argv: readonly string[],
): RunOptions & { readonly sbomDir: string | undefined } => {
  let reference: string | undefined;
  let target: string | undefined;
  let sbomDir: string | undefined;
  let scanOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--target") target = argv[++index];
    else if (arg === "--sbom-dir") sbomDir = argv[++index];
    else if (arg === "--scan-only") scanOnly = true;
    else if (arg?.startsWith("--")) usage(`unknown option ${arg}`);
    else if (reference === undefined && arg !== undefined) reference = arg;
    else usage(`unexpected argument ${arg ?? ""}`);
  }
  if (reference === undefined) usage("the source reference is required");
  if (target === undefined) usage("--target is required");
  if (!scanOnly && sbomDir === undefined) usage("--sbom-dir is required to import");
  return { reference, target, sbomDir, scanOnly };
};

const report = (result: { readonly ok: boolean }): void => {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
};

// The effects of the run, bound to this run directory. The order of the run is in src/run.ts.
const realDeps = (root: string, sbomDir: string): RunDeps => ({
  ports: (config) => realPorts({ root, sbomDir, ...config }),
  readPublicKey: async () => {
    const file = Bun.file(PUBLIC_KEY);
    return (await file.exists()) ? new Uint8Array(await file.arrayBuffer()) : undefined;
  },
  trustKey: async (bytes) => {
    await Bun.write(trustedKeyPath(root), bytes);
  },
  expectedKey: EXPECTED_PUBLIC_KEY_SHA256,
});

const main = async (): Promise<void> => {
  const options = parseArgs(process.argv.slice(2));
  const root = await createRunDir(process.env.RUNNER_TEMP ?? tmpdir());
  const stop = onStopSignal(root, (code) => process.exit(code));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  try {
    await prepareWorkspace(root);
    // A scan-only run writes no SBOM, so the directory it names is never used; the run directory stands in.
    const outcome = await runImport(options, process.env, realDeps(root, options.sbomDir ?? root));
    report(outcome);
  } finally {
    // Never throws: a failed removal is reported on stderr, and the exit status above stands.
    removeRunDirOrReport(root);
  }
};

await main();
