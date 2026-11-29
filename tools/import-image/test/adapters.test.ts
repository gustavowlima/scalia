import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  loginRegistry,
  parseDigest,
  parseIsIndex,
  parseTrivyReport,
  type RunOptions,
  type RunOutput,
  realPorts,
  runArgv,
  sbomArgs,
  scanArgs,
  signArgs,
  TRIVY_DB,
  TRIVY_JAVA_DB,
  verifyArgs,
} from "@/adapters";

const digest = `sha256:${"e".repeat(64)}`;
const ROOT = "/run/import-image-test";

// The secrets a job may hold. They are set in the test process only, and every test restores them.
const SECRETS = {
  COSIGN_PRIVATE_KEY: "test-private-key-value",
  COSIGN_PASSWORD: "test-cosign-password",
  ZOT_PASSWORD: "test-zot-password",
  ZOT_USERNAME: "test-zot-user",
};
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const [name, value] of Object.entries(SECRETS)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
});
afterEach(() => {
  for (const name of Object.keys(SECRETS)) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

type Call = { readonly argv: readonly string[] } & RunOptions;

// A runner that records every call and answers with the output the test gives for the tool's name.
const recording = (answers: Record<string, RunOutput> = {}) => {
  const calls: Call[] = [];
  const run = async (argv: readonly string[], options: RunOptions): Promise<RunOutput> => {
    calls.push({ argv, ...options });
    return answers[argv[0] ?? ""] ?? { code: 0, stdout: `${digest}\n`, stderr: "" };
  };
  return { calls, run };
};

const ports = (run: ReturnType<typeof recording>["run"], secrets: string[] = []) =>
  realPorts(
    {
      root: ROOT,
      sbomDir: "/out",
      signing: { privateKey: SECRETS.COSIGN_PRIVATE_KEY, password: SECRETS.COSIGN_PASSWORD },
      secrets,
    },
    run,
  );

describe("argv of the real tools", () => {
  test("every command is an argv array, and the reference is one element", () => {
    const ref = `docker.io/library/alpine@${digest}`;
    expect(scanArgs(ref)).toContain(ref);
    expect(signArgs(ref)).toContain(ref);
    expect(sbomArgs(ref, "/out/sbom.json", "/run/syft.yaml")).toContain(`registry:${ref}`);
    expect(signArgs(ref)).toContain("env://COSIGN_PRIVATE_KEY");
  });

  test("the scanner ignores the checkout: the ignore file and the config are switched off by an empty value", () => {
    const argv = scanArgs(`repo@${digest}`);
    expect(argv[argv.indexOf("--ignorefile") + 1]).toBe("");
    expect(argv[argv.indexOf("--config") + 1]).toBe("");
    expect(argv).toContain("--list-all-pkgs");
    expect(argv.at(-1)).toBe(`repo@${digest}`);
  });

  test("the scanner databases come from the pinned repositories only", () => {
    const argv = scanArgs(`repo@${digest}`);
    expect(argv[argv.indexOf("--db-repository") + 1]).toBe(TRIVY_DB);
    expect(argv[argv.indexOf("--java-db-repository") + 1]).toBe(TRIVY_JAVA_DB);
    expect(TRIVY_DB).toBe("ghcr.io/aquasecurity/trivy-db:2");
  });

  test("the SBOM goes to the file given, read from the registry, with an explicit config file", () => {
    expect(sbomArgs(`repo@${digest}`, "/out/x.json", "/run/syft.yaml")).toEqual([
      "syft",
      `registry:repo@${digest}`,
      "-o",
      "spdx-json=/out/x.json",
      "-q",
      "--config",
      "/run/syft.yaml",
    ]);
  });

  test("the verification uses the copied key file, never the checkout", () => {
    expect(verifyArgs(`repo@${digest}`, "/run/cosign.pub")).toEqual([
      "cosign",
      "verify",
      "--key",
      "/run/cosign.pub",
      "--insecure-ignore-tlog=true",
      `repo@${digest}`,
    ]);
  });
});

describe("reading tool output", () => {
  test("a digest is returned only when the output is one", () => {
    expect(parseDigest(`${digest}\n`)).toBe(digest);
    expect(() => parseDigest("latest")).toThrow("did not return a digest");
  });

  test("trivy findings keep the severity and whether a fix exists, and packages are counted", () => {
    const report = JSON.stringify({
      Results: [
        {
          Packages: [{ Name: "a" }, { Name: "b" }],
          Vulnerabilities: [
            { VulnerabilityID: "CVE-1", Severity: "CRITICAL", FixedVersion: "2.0" },
            { VulnerabilityID: "CVE-2", Severity: "high" },
            { VulnerabilityID: "CVE-3", Severity: "weird", FixedVersion: "" },
          ],
        },
        { Target: "no vulnerabilities", Packages: [{ Name: "c" }] },
      ],
    });
    expect(parseTrivyReport(report)).toEqual({
      findings: [
        { id: "CVE-1", severity: "CRITICAL", fixed: true },
        { id: "CVE-2", severity: "HIGH", fixed: false },
        { id: "CVE-3", severity: "UNKNOWN", fixed: false },
      ],
      packages: 3,
    });
  });

  test("a report with no Results list is refused, not read as no findings", () => {
    expect(() => parseTrivyReport("{}")).toThrow("no Results list");
  });

  test("a report with null Results has no packages, which the policy refuses", () => {
    expect(parseTrivyReport(JSON.stringify({ Results: null }))).toEqual({
      findings: [],
      packages: 0,
    });
  });

  test("a package list that is not a list is refused", () => {
    const report = JSON.stringify({ Results: [{ Packages: "none" }] });
    expect(() => parseTrivyReport(report)).toThrow("no package list");
  });

  test("an image index is recognised by its media type, its manifest list, or both", () => {
    const index = JSON.stringify({ mediaType: "application/vnd.oci.image.index.v1+json" });
    const dockerList = JSON.stringify({
      mediaType: "application/vnd.docker.distribution.manifest.list.v2+json",
    });
    const noMediaType = JSON.stringify({ manifests: [] });
    expect(parseIsIndex(index)).toBe(true);
    expect(parseIsIndex(dockerList)).toBe(true);
    expect(parseIsIndex(noMediaType)).toBe(true);
  });

  test("a single image manifest is not an index, and an unreadable manifest is refused", () => {
    const image = JSON.stringify({
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: {},
    });
    expect(parseIsIndex(image)).toBe(false);
    expect(() => parseIsIndex("{}")).toThrow("cannot tell");
  });
});

describe("the process boundary", () => {
  test("a child process gets exactly the environment it is given, never the job's secrets", async () => {
    const output = await runArgv(["env"], { cwd: "/", env: { PATH: process.env.PATH ?? "" } });
    expect(output.code).toBe(0);
    expect(output.stdout).not.toContain(SECRETS.COSIGN_PRIVATE_KEY);
    expect(output.stdout).not.toContain(SECRETS.ZOT_PASSWORD);
    expect(output.stdout).not.toContain("COSIGN_");
    expect(output.stdout).not.toContain("ZOT_");
  });

  test("runArgv passes stdin to the process", async () => {
    const output = await runArgv(["cat"], {
      cwd: "/",
      env: { PATH: process.env.PATH ?? "" },
      stdin: "from-stdin",
    });
    expect(output).toEqual({ code: 0, stdout: "from-stdin", stderr: "" });
  });
});

describe("the environment and directory of each tool", () => {
  test("every tool runs in the empty working directory of the run", async () => {
    const { calls, run } = recording({ trivy: { code: 0, stdout: '{"Results":[]}', stderr: "" } });
    await ports(run).resolveDigest("repo:1");
    await ports(run).scan(`repo@${digest}`);
    expect(calls.every((call) => call.cwd === `${ROOT}/cwd`)).toBe(true);
  });

  test("the scanners get no secret and no registry login", async () => {
    const { calls, run } = recording({ trivy: { code: 0, stdout: '{"Results":[]}', stderr: "" } });
    await ports(run).scan(`repo@${digest}`);
    const env = calls[0]?.env ?? {};
    expect(env).not.toHaveProperty("COSIGN_PRIVATE_KEY");
    expect(env).not.toHaveProperty("COSIGN_PASSWORD");
    expect(env).not.toHaveProperty("DOCKER_CONFIG");
    expect(JSON.stringify(env)).not.toContain(SECRETS.COSIGN_PRIVATE_KEY);
  });

  test("the key and its password reach cosign's environment only, and never its argv", async () => {
    const { calls, run } = recording();
    await ports(run).sign(`zot/acme/alpine@${digest}`);
    const call = calls[0];
    expect(call?.env.COSIGN_PRIVATE_KEY).toBe(SECRETS.COSIGN_PRIVATE_KEY);
    expect(call?.env.COSIGN_PASSWORD).toBe(SECRETS.COSIGN_PASSWORD);
    expect(call?.argv.join(" ")).not.toContain(SECRETS.COSIGN_PRIVATE_KEY);
    expect(call?.argv.join(" ")).not.toContain(SECRETS.COSIGN_PASSWORD);
  });

  test("a sign call without a key in the run is refused, not run with an empty key", async () => {
    const { calls, run } = recording();
    const bare = realPorts({ root: ROOT, sbomDir: "/out", secrets: [] }, run);
    await expect(bare.sign(`zot/acme/alpine@${digest}`)).rejects.toThrow("no signing key");
    expect(calls).toEqual([]);
  });

  test("the registry login reaches crane through stdin, never argv, and the docker config is the run's own", async () => {
    const { calls, run } = recording();
    await loginRegistry(ROOT, "zot.example.com", SECRETS.ZOT_USERNAME, SECRETS.ZOT_PASSWORD, run);
    expect(calls[0]?.stdin).toBe(SECRETS.ZOT_PASSWORD);
    expect(calls[0]?.argv.join(" ")).not.toContain(SECRETS.ZOT_PASSWORD);
    expect(calls[0]?.env.DOCKER_CONFIG).toBe(`${ROOT}/docker`);
  });

  test("a copy runs with the registry login only", async () => {
    const { calls, run } = recording();
    await ports(run).copy(`repo@${digest}`, `zot/acme/repo:1`);
    expect(calls.every((call) => call.env.DOCKER_CONFIG === `${ROOT}/docker`)).toBe(true);
    expect(calls.every((call) => !("COSIGN_PRIVATE_KEY" in call.env))).toBe(true);
  });

  test("a failing command reports its exit code, and secret values are scrubbed from the error", async () => {
    const leaky = `error with ${SECRETS.ZOT_PASSWORD} inside`;
    const { run } = recording({ crane: { code: 1, stdout: "", stderr: leaky } });
    const scrubbed = ports(run, [SECRETS.ZOT_PASSWORD]);
    const failure = await scrubbed.resolveDigest("repo:1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("crane exited 1");
    expect((failure as Error).message).not.toContain(SECRETS.ZOT_PASSWORD);
  });
});

describe("the target tag check", () => {
  test("a tag the registry says is unknown is absent", async () => {
    const { run } = recording({
      crane: { code: 1, stdout: "", stderr: "MANIFEST_UNKNOWN: manifest unknown" },
    });
    expect(await ports(run).targetDigest(`zot/acme/alpine:3.20`)).toBeUndefined();
  });

  test("any other failure means the check could not tell, and it throws", async () => {
    const { run } = recording({ crane: { code: 1, stdout: "", stderr: "UNAUTHORIZED" } });
    await expect(ports(run).targetDigest(`zot/acme/alpine:3.20`)).rejects.toThrow("UNAUTHORIZED");
  });

  test("a tag that exists returns its digest", async () => {
    const { run } = recording();
    expect(await ports(run).targetDigest(`zot/acme/alpine:3.20`)).toBe(digest);
  });
});
