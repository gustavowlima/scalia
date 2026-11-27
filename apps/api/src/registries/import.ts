// Import of an external image into the organization's Zot registry (ADR-035, ADR-026).
// Order: resolve digest, scan, SBOM, sign with the CI key, publish. Publish is last, so a failure
// before it leaves nothing published. The plan is pure: every side effect goes through an injected port.
import type { Result } from "@/domains/custom";
import type {
  PinnedImage,
  RegistryConnection,
  RegistryConnectionInput,
} from "@/registries/connection";
import { imageRefAllowed, validateRegistryConnection } from "@/registries/connection";

export type ImportStep = "validate" | "resolve" | "scan" | "sbom" | "sign" | "publish";

export type ImportFailure = {
  readonly ok: false;
  readonly step: ImportStep;
  readonly cause: string;
  readonly fix: string;
};

// On success, value is the Zot reference the image was published to (digest pinned).
export type ImportResult = { readonly ok: true; readonly value: string } | ImportFailure;

export type Severity = "critical" | "high" | "medium" | "low" | "unknown";
export type ScanResult = { readonly findings: ReadonlyArray<{ readonly severity: Severity }> };
export type ScanFailOn = "critical" | "high" | "none";
export type ImportPolicy = { readonly scanFailOn: ScanFailOn; readonly requireSbom: true };
export type ZotDestination = { readonly host: string; readonly organization: string };

// Ports receive digest references only. Only publish gets the Zot target.
export type ImportPorts = {
  readonly resolveDigest: (reference: string) => Promise<string>;
  readonly scan: (digestRef: string) => Promise<ScanResult>;
  readonly sbom: (digestRef: string) => Promise<void>;
  readonly sign: (digestRef: string) => Promise<void>;
  readonly publish: (digestRef: string, zotTarget: string) => Promise<void>;
};

export type ImportInput = {
  readonly connection: RegistryConnectionInput;
  readonly reference: string;
  readonly policy: ImportPolicy;
  readonly zot: ZotDestination;
  readonly ports: ImportPorts;
};

type Outcome<T> = { readonly ok: true; readonly value: T } | ImportFailure;

const FIX = {
  zot: "Use the Zot host, for example zot.example.com, and a lowercase organization slug, for example acme",
  resolve:
    "Check the reference exists on the source registry and that the connection credential can read it",
  resolveMismatch:
    "The tag now points to another repository or registry; import the reference again after checking it",
  scanPort: "Check the scanner can reach the image and retry; nothing was published",
  scanFindings:
    "Patch or replace the image with one that has no finding at or above the policy level, then import its new digest",
  sbom: "Check the SBOM generator can read the image and retry; an image without an SBOM is never imported",
  sign: "Check the organization's CI signing key is available to the pipeline and retry; nothing was published",
  publish:
    "Check Zot is reachable and the CI push identity can write the repository, then retry the import",
} as const;

// Unknown severity counts as critical: a finding that cannot be classified fails closed.
const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 3,
  high: 2,
  medium: 1,
  low: 0,
  unknown: 3,
};
// "none" is infinite, so no rank reaches it and no finding refuses the import.
const FAIL_RANK: Readonly<Record<ScanFailOn, number>> = {
  critical: 3,
  high: 2,
  none: Number.POSITIVE_INFINITY,
};

const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const ZOT_HOST = /^[a-z0-9.-]+(?::\d{1,5})?$/;
const ZOT_ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PLACEHOLDER_DIGEST = `@sha256:${"0".repeat(64)}`;

const fail = (step: ImportStep, cause: string, fix: string): ImportFailure => ({
  ok: false,
  step,
  cause,
  fix,
});

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "unknown error";

// A port that throws stops the plan at its step. Only the message is kept, never the stack.
const attempt = async <T>(
  step: ImportStep,
  fix: string,
  run: () => Promise<T>,
): Promise<Outcome<T>> => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return fail(step, `${step} failed: ${messageOf(error)}`, fix);
  }
};

// imageRefAllowed takes digest pins only, so a tag is checked by swapping in a placeholder digest.
// Host and repository rules stay in one place; the placeholder is never sent to a port.
const checkReference = (reference: string, connection: RegistryConnection): Result<PinnedImage> => {
  if (reference.includes("@")) return imageRefAllowed(reference, connection);
  const colon = reference.lastIndexOf(":");
  const isTag = colon > reference.lastIndexOf("/") && TAG.test(reference.slice(colon + 1));
  if (!isTag)
    return {
      ok: false,
      cause: "reference is neither a tag nor a digest",
      fix: "Use repository:tag or repository@sha256:<64 hex> on the connection's registry",
    };
  return imageRefAllowed(`${reference.slice(0, colon)}${PLACEHOLDER_DIGEST}`, connection);
};

// Imported images keep their source host and repository, so two source registries cannot collide.
const zotTargetOf = (zot: ZotDestination, sourceHost: string, pinned: PinnedImage): string =>
  `${zot.host}/${zot.organization}/imports/${sourceHost.replace(":", "-")}/${pinned.repository}@sha256:${pinned.digest}`;

export const planImageImport = async (input: ImportInput): Promise<ImportResult> => {
  const { reference, policy, zot, ports } = input;

  const checked = validateRegistryConnection(input.connection);
  if (!checked.ok) return fail("validate", checked.cause, checked.fix);
  const connection = checked.value;

  const requested = checkReference(reference, connection);
  if (!requested.ok) return fail("validate", requested.cause, requested.fix);

  if (!ZOT_HOST.test(zot.host) || !ZOT_ORGANIZATION.test(zot.organization))
    return fail("validate", "zot host or organization is not valid", FIX.zot);

  const resolved = await attempt("resolve", FIX.resolve, () => ports.resolveDigest(reference));
  if (!resolved.ok) return resolved;

  // The port may only answer with a digest of the same repository on the connection's registry.
  const pinned = imageRefAllowed(resolved.value, connection);
  if (!pinned.ok) return fail("resolve", pinned.cause, pinned.fix);
  if (pinned.value.repository !== requested.value.repository)
    return fail(
      "resolve",
      `resolved digest belongs to ${pinned.value.repository}, not ${requested.value.repository}`,
      FIX.resolveMismatch,
    );

  const sourceHost = new URL(connection.endpoint).host;
  const digestRef = `${sourceHost}/${pinned.value.repository}@sha256:${pinned.value.digest}`;

  const scan = await attempt("scan", FIX.scanPort, () => ports.scan(digestRef));
  if (!scan.ok) return scan;
  const threshold = FAIL_RANK[policy.scanFailOn];
  const blocking = scan.value.findings.filter(
    (finding) => SEVERITY_RANK[finding.severity] >= threshold,
  ).length;
  if (blocking > 0)
    return fail(
      "scan",
      `scan found ${blocking} finding(s) at or above ${policy.scanFailOn}`,
      FIX.scanFindings,
    );

  const sbom = await attempt("sbom", FIX.sbom, () => ports.sbom(digestRef));
  if (!sbom.ok) return sbom;

  const signed = await attempt("sign", FIX.sign, () => ports.sign(digestRef));
  if (!signed.ok) return signed;

  const target = zotTargetOf(zot, sourceHost, pinned.value);
  const published = await attempt("publish", FIX.publish, () => ports.publish(digestRef, target));
  if (!published.ok) return published;

  return { ok: true, value: target };
};
