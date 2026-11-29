import { describe, expect, test } from "bun:test";
import type { ImportRequest, Ports, ScanReport } from "@/pipeline";
import { importImage, scanImage } from "@/pipeline";
import { DIGEST, fakes, OTHER, REFERENCE, TARGET } from "./support/ports";

const request = (ports: Ports, reference = REFERENCE): ImportRequest => ({
  reference,
  target: TARGET,
  ports,
});

describe("importing an external image", () => {
  test("an untagged reference is refused before any port runs", async () => {
    const { ports, calls } = fakes();
    const result = await importImage(request(ports, "docker.io/library/alpine"));
    expect(result).toMatchObject({ ok: false, step: "reference" });
    expect(calls).toEqual([]);
  });

  test("a digest that has a fixed CRITICAL finding is refused at scan, and nothing is copied or signed", async () => {
    const { ports, calls } = fakes({}, [
      { id: "CVE-2026-0001", severity: "CRITICAL", fixed: true },
    ]);
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "scan" });
    expect(calls).toEqual([
      `resolve docker.io/library/alpine:3.20`,
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
    ]);
  });

  // Policy change (finding 4): this case used to pass. It now refuses, as in the panel's import policy.
  test("an unfixed HIGH finding refuses the import, as in the panel's policy", async () => {
    const { ports, calls } = fakes({}, [{ id: "CVE-2026-0002", severity: "HIGH", fixed: false }]);
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "scan" });
    expect(calls.some((call) => call.startsWith("sign"))).toBe(false);
  });

  test("an UNKNOWN finding refuses, fixed or not, and a MEDIUM finding does not", async () => {
    const unknown = fakes({}, [{ id: "CVE-2026-0003", severity: "UNKNOWN", fixed: false }]);
    expect(await importImage(request(unknown.ports))).toMatchObject({ ok: false, step: "scan" });
    const medium = fakes({}, [{ id: "CVE-2026-0004", severity: "MEDIUM", fixed: true }]);
    expect(await importImage(request(medium.ports))).toMatchObject({ ok: true, findings: 1 });
  });

  test("the signature is produced only after the scan has passed and the copy holds the scanned digest", async () => {
    const { ports, calls } = fakes();
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: true, copied: true });
    expect(calls).toEqual([
      "resolve docker.io/library/alpine:3.20",
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
      "sbom",
      "login",
      `target ${TARGET}/alpine:3.20`,
      `copy ${TARGET}/alpine:3.20`,
      `sign ${TARGET}/alpine@${DIGEST}`,
      `verify ${TARGET}/alpine@${DIGEST}`,
    ]);
  });

  test("a scanner that throws refuses the import at scan and signs nothing", async () => {
    const { ports, calls } = fakes({
      scan: async () => {
        throw new Error("trivy exited 1: database download failed");
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "scan" });
    expect(calls.some((call) => call.startsWith("sign"))).toBe(false);
    expect(calls.some((call) => call.startsWith("copy"))).toBe(false);
  });

  test("a pinned digest that the tag no longer resolves to is refused before the scan", async () => {
    const { ports, calls } = fakes();
    const result = await importImage(request(ports, `docker.io/library/alpine:3.20@${OTHER}`));
    expect(result).toMatchObject({ ok: false, step: "resolve" });
    expect(calls).toEqual(["resolve docker.io/library/alpine:3.20"]);
  });

  test("a copy that holds another digest is refused, and the image is not signed", async () => {
    const { ports, calls } = fakes({ copy: async () => OTHER });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    expect(calls.some((call) => call.startsWith("sign"))).toBe(false);
  });

  test("a signer failure is reported at sign, with the fix", async () => {
    const { ports } = fakes({
      sign: async () => {
        throw new Error("cosign exited 1: key not found");
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "sign" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.fix).toContain("retry");
  });

  test("a target that is not a registry host and organization is refused", async () => {
    const { ports, calls } = fakes();
    const result = await importImage({ reference: REFERENCE, target: "Zot Example/Acme", ports });
    expect(result).toMatchObject({ ok: false, step: "reference" });
    expect(calls).toEqual([]);
  });

  test("a target that starts with a dash is refused, so it cannot inject a flag", async () => {
    const { ports, calls } = fakes();
    const result = await importImage({ reference: REFERENCE, target: "--insecure/acme", ports });
    expect(result).toMatchObject({ ok: false, step: "reference" });
    expect(calls).toEqual([]);
  });
});

describe("the gate", () => {
  test("an image index is refused at resolve, before the scan, with a cause and a fix", async () => {
    const { ports, calls } = fakes({ isIndex: async () => true });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "resolve" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.cause).toContain("multi-platform image index");
    expect(result.fix).toContain("not supported");
    expect(calls.some((call) => call.startsWith("scan"))).toBe(false);
  });

  test("a scan that reads no packages is refused: it cannot show the image was read", async () => {
    const { ports, calls } = fakes({
      scan: async (): Promise<ScanReport> => ({ findings: [], packages: 0 }),
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "scan" });
    expect(calls.some((call) => call.startsWith("copy") || call.startsWith("sign"))).toBe(false);
  });

  test("scanImage runs the gate only: it never copies, signs or writes an SBOM", async () => {
    const { ports, calls } = fakes({}, [{ id: "CVE-2026-0005", severity: "LOW", fixed: false }]);
    const result = await scanImage(request(ports));
    expect(result).toEqual({ ok: true, digest: DIGEST, findings: 1, packages: 14 });
    expect(calls).toEqual([
      "resolve docker.io/library/alpine:3.20",
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
    ]);
  });

  test("a verify failure is refused at verify, after the signature", async () => {
    const { ports, calls } = fakes({
      verify: async () => {
        throw new Error("cosign exited 1: no matching signatures");
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "verify" });
    expect(calls).toContain(`sign ${TARGET}/alpine@${DIGEST}`);
  });
});

describe("the target tag", () => {
  test("a tag that exists with another digest is refused before the copy, and never overwritten", async () => {
    const { ports, calls } = fakes({ targetDigest: async () => OTHER });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    expect(calls.some((call) => call.startsWith("copy"))).toBe(false);
    expect(calls.some((call) => call.startsWith("sign"))).toBe(false);
  });

  test("a tag that exists with the same digest is a no-op copy, and the image is still signed", async () => {
    const { ports, calls } = fakes({ targetDigest: async () => DIGEST });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: true, copied: false });
    expect(calls.some((call) => call.startsWith("copy"))).toBe(false);
    expect(calls).toContain(`sign ${TARGET}/alpine@${DIGEST}`);
  });

  test("a tag that another writer moves after our copy is refused by the post-copy read, with the cause and the fix", async () => {
    // Models a move that lands after our copy: the re-read returns the writer's digest.
    const { ports, calls } = fakes({ copy: async () => OTHER });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.cause).toContain(OTHER);
    expect(result.fix).toContain("changed while the import ran");
    expect(result.fix).toContain("re-run");
    expect(calls).not.toContain(`sign ${TARGET}/alpine@${DIGEST}`);
  });

  test("a tag that another writer moves between the check and the copy is refused when the post-copy read differs, and not signed", async () => {
    // The writer sets the tag after our check (absent) and before the copy; the registry keeps the writer's digest, so
    // the post-copy read shows OTHER, not the scanned digest.
    let tag: string | undefined;
    const { ports, calls } = fakes({
      targetDigest: async (targetRef) => {
        calls.push(`target ${targetRef}`);
        tag = OTHER;
        return undefined;
      },
      copy: async (_source, target) => {
        calls.push(`copy ${target}`);
        return tag ?? DIGEST;
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.cause).toContain(OTHER);
    expect(calls.some((call) => call.startsWith("sign") || call.startsWith("verify"))).toBe(false);
  });

  test("a move between the check and the copy that our copy replaces is not caught: the import signs (the residual that tag immutability closes)", async () => {
    // Pins the known window. The copy overwrites the writer's digest, the re-read sees the scanned digest, and the
    // run signs. This test fails if the window is closed in code, which is the signal to update docs/operations/ci.md.
    let tag: string | undefined;
    const { ports, calls } = fakes({
      targetDigest: async (targetRef) => {
        calls.push(`target ${targetRef}`);
        tag = OTHER;
        return undefined;
      },
      copy: async (_source, target) => {
        calls.push(`copy ${target}`);
        tag = DIGEST;
        return tag;
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: true, copied: true });
    expect(calls).toContain(`sign ${TARGET}/alpine@${DIGEST}`);
  });

  test("a login failure after the gate is refused at copy, before the target check, and nothing is copied or signed", async () => {
    const { ports, calls } = fakes({
      login: async () => {
        throw new Error("registry login to zot.example.com failed (exit 1)");
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.fix).toContain("nothing was copied or signed");
    // The whole run up to the refusal: the gate, the SBOM, then the failed login, and no later call.
    expect(calls).toEqual([
      "resolve docker.io/library/alpine:3.20",
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
      "sbom",
    ]);
  });

  test("a tag that holds another unscanned digest before the copy is refused, and the fix names the registry protection, the registry's history and the re-run", async () => {
    const { ports } = fakes({ targetDigest: async () => OTHER });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    if (result.ok) throw new Error("expected a refusal");
    // The tag is protected at the registry, so the owner cannot delete or overwrite it here: the fix names the registry.
    expect(result.fix).toContain("registry protects the tag");
    expect(result.fix).toContain("registry's history");
    expect(result.fix).toContain("restore the scanned digest");
    expect(result.fix).toContain("re-run");
    expect(result.fix).not.toContain("delete the tag");
    expect(result.fix).not.toContain("another tag");
  });

  test("a target check that cannot tell refuses the import before the copy", async () => {
    const { ports, calls } = fakes({
      targetDigest: async () => {
        throw new Error("crane digest exited 1: UNAUTHORIZED");
      },
    });
    const result = await importImage(request(ports));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    expect(calls.some((call) => call.startsWith("copy"))).toBe(false);
  });
});
