import type { Finding, Ports, ScanReport } from "@/pipeline";

// The one fake of the import ports. Each call is recorded in order, so a test can check what ran and what did not.
// Pass a shared calls array to record other effects (the key read, the login) in the same order.
export const DIGEST = `sha256:${"a".repeat(64)}`;
export const OTHER = `sha256:${"b".repeat(64)}`;
export const TARGET = "zot.example.com/acme";
export const REFERENCE = "docker.io/library/alpine:3.20";

export const fakes = (
  overrides: Partial<Ports> = {},
  findings: ReadonlyArray<Finding> = [],
  calls: string[] = [],
) => {
  const ports: Ports = {
    resolveDigest: async (reference) => {
      calls.push(`resolve ${reference}`);
      return DIGEST;
    },
    isIndex: async (digestRef) => {
      calls.push(`index ${digestRef}`);
      return false;
    },
    scan: async (digestRef): Promise<ScanReport> => {
      calls.push(`scan ${digestRef}`);
      return { findings, packages: 14 };
    },
    sbom: async () => {
      calls.push("sbom");
      return "/work/sbom.spdx.json";
    },
    login: async () => {
      calls.push("login");
    },
    targetDigest: async (targetRef) => {
      calls.push(`target ${targetRef}`);
      return undefined;
    },
    copy: async (_source, target) => {
      calls.push(`copy ${target}`);
      return DIGEST;
    },
    sign: async (ref) => {
      calls.push(`sign ${ref}`);
    },
    verify: async (ref) => {
      calls.push(`verify ${ref}`);
    },
    ...overrides,
  };
  return { ports, calls };
};
