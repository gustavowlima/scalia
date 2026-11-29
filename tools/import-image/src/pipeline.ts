// The import of one external image (T092, ADR-035). Two entry points share one gate, in this order:
//   gate:         resolve the tag to a digest, refuse an image index, scan the digest, apply the policy
//   importImage:  gate, then SBOM, registry login, check the target tag, copy to Zot, sign, verify
// scanImage runs the gate alone: the scan job has no secret, and the signing job runs the gate again on the pinned
// digest. Every side effect is a port; the order and the policy live here. Process details are in adapters.ts.
import { type ImageReference, parseReference } from "@/reference";

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
// fixed: a patched version exists. It is reported; the policy does not depend on it.
export type Finding = { readonly id: string; readonly severity: Severity; readonly fixed: boolean };
// packages: how many packages the scanner read from the image. Zero means the scan saw no package database.
export type ScanReport = { readonly findings: ReadonlyArray<Finding>; readonly packages: number };

export type Step = "reference" | "resolve" | "scan" | "sbom" | "copy" | "sign" | "verify";

export type Ports = {
  // Tag reference in, manifest digest ("sha256:...") out.
  readonly resolveDigest: (reference: string) => Promise<string>;
  // True when the digest names an image index (several platforms). The scan and the signature cover one manifest.
  readonly isIndex: (digestRef: string) => Promise<boolean>;
  readonly scan: (digestRef: string) => Promise<ScanReport>;
  // Writes the SBOM for the digest and returns where it was written.
  readonly sbom: (digestRef: string) => Promise<string>;
  // Writes the registry login for this run. Called after the gate, so a refused scan never logs in. Throws on failure.
  readonly login: () => Promise<void>;
  // The digest the target tag holds, or undefined when the tag does not exist yet. Throws when it cannot tell.
  readonly targetDigest: (targetRef: string) => Promise<string | undefined>;
  // Copies the digest to the target reference and returns the digest the target holds.
  readonly copy: (digestRef: string, targetRef: string) => Promise<string>;
  readonly sign: (targetDigestRef: string) => Promise<void>;
  // Checks the signature on the target digest with the trusted key. Throws when it does not verify.
  readonly verify: (targetDigestRef: string) => Promise<void>;
};

export type ImportRequest = {
  readonly reference: string;
  // Host and organization in the Zot registry, for example zot.example.com/acme.
  readonly target: string;
  readonly ports: Ports;
};

export type Imported = {
  readonly ok: true;
  readonly digest: string;
  readonly targetDigestRef: string;
  readonly sbomPath: string;
  readonly findings: number;
  // false when the target already held the scanned digest: the copy was a no-op and the signature was still made.
  readonly copied: boolean;
};
export type Scanned = {
  readonly ok: true;
  readonly digest: string;
  readonly findings: number;
  readonly packages: number;
};
export type Refused = {
  readonly ok: false;
  readonly step: Step;
  readonly cause: string;
  readonly fix: string;
};
export type ImportResult = Imported | Refused;
export type ScanResult = Scanned | Refused;

export const refused = (step: Step, cause: string, fix: string): Refused => ({
  ok: false,
  step,
  cause,
  fix,
});

// The severities that refuse the import, fixed or not. This matches the panel's import policy
// (apps/api/src/registries/import.ts) for its default threshold ("high") only. The panel's threshold is set per
// connection (scanFailOn: "critical" blocks CRITICAL and UNKNOWN only; "none" blocks nothing), and this tool does not
// read it. An unfixed finding is still in the image that would be published. UNKNOWN refuses too: a finding that cannot
// be classified fails closed.
const BLOCKING: ReadonlySet<Severity> = new Set(["CRITICAL", "HIGH", "UNKNOWN"]);

export const blockingFindings = (findings: ReadonlyArray<Finding>): ReadonlyArray<Finding> =>
  findings.filter((finding) => BLOCKING.has(finding.severity));

const FIX = {
  resolve:
    "check the reference exists on the source registry and that the pipeline can read it; a pinned digest must match the tag",
  scanPort:
    "check the scanner can read the image and reach its vulnerability database, then retry; nothing was copied or signed",
  scanFindings:
    "replace or patch the image so that no CRITICAL, HIGH or UNKNOWN finding remains, then import its new digest; nothing was copied or signed",
  scanEmpty:
    "check the image has a package database the scanner reads; an image with no package manager is not imported yet (docs/operations/ci.md)",
  index:
    "an image index is not supported by this import yet: import a reference to a single-platform image, or add index support (docs/operations/ci.md)",
  sbom: "check the SBOM tool can read the image and retry; an image without an SBOM is never imported",
  login:
    "check ZOT_USERNAME and ZOT_PASSWORD and that Zot is reachable; nothing was copied or signed",
  targetCheck:
    "check Zot is reachable and the CI identity can read the repository; a missing tag must answer MANIFEST_UNKNOWN. Nothing was copied or signed",
  // Before the copy: the tag holds a digest this run did not scan. The registry protects the tag (tag immutability,
  // docs/operations/ci.md step 7), so this run cannot replace it, and the tool does not delete tags: the fix is at the
  // registry. Whether immutability also blocks a delete is not checked here, so the text does not name a delete.
  targetOverwrite:
    "the tag holds a digest this run did not scan, and the registry protects the tag, so this run cannot replace it: find who moved the tag in the registry's history, then either restore the scanned digest with the registry's own tooling and re-run this import under the same tag, or publish the image under a new tag and import that; nothing was copied or signed",
  // After the copy: the tag holds another digest, so another writer changed it during the run. Same registry fix.
  targetMoved:
    "the tag changed while the import ran, and the registry protects the tag: find who moved it in the registry's history, then restore the scanned digest with the registry's own tooling or publish under a new tag, and re-run; nothing was signed",
  copy: "check Zot is reachable and the CI push identity can write the repository, then retry; nothing was signed",
  sign: "check the CI signing key is available to the job and retry; the copy in Zot is unsigned until then and the agent refuses it",
  verify:
    "check images/cosign.pub matches the expected fingerprint and that Zot holds the signature; the copy in Zot is unverified and the agent refuses it",
} as const;

type Outcome<T> = { readonly ok: true; readonly value: T } | Refused;

// Runs one port. A port that throws is a refusal at its step, never a crash that could skip a check.
const attempt = async <T>(step: Step, fix: string, run: () => Promise<T>): Promise<Outcome<T>> => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return refused(step, error instanceof Error ? error.message : String(error), fix);
  }
};

// The target host and organization. The host starts with a letter or digit, so no value can read as a flag.
const TARGET = /^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?\/[a-z0-9][a-z0-9._-]*$/;

const targetRepository = (target: string, reference: ImageReference): string =>
  `${target}/${reference.name}`;

type Gated = {
  readonly digest: string;
  readonly sourceRef: string;
  readonly reference: ImageReference;
  readonly report: ScanReport;
};

// The gate: everything before the SBOM. It writes nothing to any registry.
const gate = async (request: ImportRequest): Promise<Outcome<Gated>> => {
  const parsed = parseReference(request.reference);
  if (!parsed.ok) return refused("reference", parsed.cause, parsed.fix);
  if (!TARGET.test(request.target))
    return refused(
      "reference",
      `the target "${request.target}" is not a registry host and organization`,
      "use a lowercase host and organization, for example zot.example.com/acme",
    );
  const reference = parsed.value;
  const { ports } = request;

  const resolved = await attempt("resolve", FIX.resolve, () =>
    ports.resolveDigest(`${reference.repository}:${reference.tag}`),
  );
  if (!resolved.ok) return resolved;
  const digest = resolved.value;
  if (reference.pinnedDigest !== undefined && reference.pinnedDigest !== digest)
    return refused(
      "resolve",
      `the tag ${reference.tag} now points to ${digest}, not the pinned ${reference.pinnedDigest}`,
      FIX.resolve,
    );
  const sourceRef = `${reference.repository}@${digest}`;

  const index = await attempt("resolve", FIX.index, () => ports.isIndex(sourceRef));
  if (!index.ok) return index;
  if (index.value)
    return refused(
      "resolve",
      `${reference.repository}:${reference.tag} is a multi-platform image index; this import scans and signs one image manifest`,
      FIX.index,
    );

  const scanned = await attempt("scan", FIX.scanPort, () => ports.scan(sourceRef));
  if (!scanned.ok) return scanned;
  // A scan that read no packages says nothing about the image, so it is refused rather than read as clean.
  if (scanned.value.packages === 0)
    return refused(
      "scan",
      "the scan read no packages from the image, so it cannot show that the package database was checked",
      FIX.scanEmpty,
    );
  const blocking = blockingFindings(scanned.value.findings);
  if (blocking.length > 0) {
    const ids = blocking.map((finding) => `${finding.id} (${finding.severity})`).join(", ");
    return refused(
      "scan",
      `${blocking.length} CRITICAL, HIGH or UNKNOWN finding(s): ${ids}`,
      FIX.scanFindings,
    );
  }

  return { ok: true, value: { digest, sourceRef, reference, report: scanned.value } };
};

// The scan job: resolve and scan only. Nothing is copied, signed or written to a registry.
export const scanImage = async (request: ImportRequest): Promise<ScanResult> => {
  const gated = await gate(request);
  if (!gated.ok) return gated;
  return {
    ok: true,
    digest: gated.value.digest,
    findings: gated.value.report.findings.length,
    packages: gated.value.report.packages,
  };
};

export const importImage = async (request: ImportRequest): Promise<ImportResult> => {
  const gated = await gate(request);
  if (!gated.ok) return gated;
  const { digest, sourceRef, reference, report } = gated.value;
  const { ports } = request;

  const sbom = await attempt("sbom", FIX.sbom, () => ports.sbom(sourceRef));
  if (!sbom.ok) return sbom;

  // The first registry touch: the login comes after the gate, so a refused scan never logs in.
  const logged = await attempt("copy", FIX.login, () => ports.login());
  if (!logged.ok) return logged;

  const repository = targetRepository(request.target, reference);
  const targetRef = `${repository}:${reference.tag}`;
  const existing = await attempt("copy", FIX.targetCheck, () => ports.targetDigest(targetRef));
  if (!existing.ok) return existing;
  // A tag that exists with another digest is not overwritten by this run. The check below is not atomic with the copy:
  // a writer can set the tag between them (see the comment after the copy).
  if (existing.value !== undefined && existing.value !== digest)
    return refused(
      "copy",
      `the tag ${reference.tag} in the target already points to ${existing.value}, not the scanned ${digest}; nothing was copied or signed`,
      FIX.targetOverwrite,
    );
  const copied = existing.value === undefined;
  if (copied) {
    const copy = await attempt("copy", FIX.copy, () => ports.copy(sourceRef, targetRef));
    if (!copy.ok) return copy;
    // The check above is NOT atomic with the copy. A writer that sets the tag between them is replaced by our copy, and
    // this re-read then sees the scanned digest and the import signs: the re-read does not catch that move. It catches a
    // move that lands after our copy, or a copy that did not replace the tag. Closing the window is the registry's job:
    // tag immutability at Zot, a required step before the first run (docs/operations/ci.md, manual step 7).
    if (copy.value !== digest)
      return refused(
        "copy",
        `the tag ${reference.tag} holds ${copy.value} after the copy, not the scanned ${digest}; the image was not signed`,
        FIX.targetMoved,
      );
  }

  // Only here: the scan passed, and the target holds the scanned digest (copied now, or already there).
  // The signature names the digest, never the tag.
  const targetDigestRef = `${repository}@${digest}`;
  const signed = await attempt("sign", FIX.sign, () => ports.sign(targetDigestRef));
  if (!signed.ok) return signed;
  const verified = await attempt("verify", FIX.verify, () => ports.verify(targetDigestRef));
  if (!verified.ok) return verified;

  return {
    ok: true,
    digest,
    targetDigestRef,
    sbomPath: sbom.value,
    findings: report.findings.length,
    copied,
  };
};
