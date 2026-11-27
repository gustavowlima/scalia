import { expect, test } from "bun:test";
import type { ImportInput, ImportPorts, Severity } from "@/registries/import";
import { planImageImport } from "@/registries/import";

const HEX = "b".repeat(64);
const DIGEST_REF = `ghcr.io/acme/app@sha256:${HEX}`;
const ZOT = { host: "zot.acme.example", organization: "acme" };
const POLICY = { scanFailOn: "critical", requireSbom: true } as const;

type Options = {
  readonly findings?: readonly Severity[];
  readonly fail?: string;
  readonly resolvesTo?: string;
};

// Every port records its call, so a test can assert which steps ran and in what order.
const harness = ({ findings = [], fail, resolvesTo = DIGEST_REF }: Options = {}) => {
  const calls: string[] = [];
  const signed: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (fail === name) throw new Error(`${name} port broke`);
  };
  const ports: ImportPorts = {
    resolveDigest: async () => {
      step("resolve");
      return resolvesTo;
    },
    scan: async () => {
      step("scan");
      return { findings: findings.map((severity) => ({ severity })) };
    },
    sbom: async () => {
      step("sbom");
    },
    sign: async (digestRef) => {
      step("sign");
      signed.push(digestRef);
    },
    publish: async () => {
      step("publish");
    },
  };
  return { ports, calls, signed };
};

const importOf = (ports: ImportPorts, overrides: Partial<ImportInput> = {}): ImportInput => ({
  connection: { kind: "ghcr" },
  reference: "ghcr.io/acme/app:1.2.3",
  policy: POLICY,
  zot: ZOT,
  ports,
  ...overrides,
});

test("a clean image runs resolve, scan, sbom, sign and publish in order and publishes to Zot", async () => {
  const h = harness();
  const result = await planImageImport(importOf(h.ports));
  expect(h.calls).toEqual(["resolve", "scan", "sbom", "sign", "publish"]);
  expect(result).toEqual({
    ok: true,
    value: `zot.acme.example/acme/imports/ghcr.io/acme/app@sha256:${HEX}`,
  });
});

test("sign receives the digest reference, never a tag", async () => {
  const h = harness();
  await planImageImport(importOf(h.ports));
  expect(h.signed).toEqual([DIGEST_REF]);
});

test("a resolver that answers with a tag stops the plan before sign", async () => {
  const h = harness({ resolvesTo: "ghcr.io/acme/app:1.2.3" });
  const result = await planImageImport(importOf(h.ports));
  expect(result).toMatchObject({ ok: false, step: "resolve" });
  expect(h.calls).toEqual(["resolve"]);
  expect(h.signed).toEqual([]);
});

test("a finding at the failing severity refuses before sign and publish", async () => {
  const h = harness({ findings: ["low", "critical"] });
  const result = await planImageImport(importOf(h.ports));
  expect(result).toEqual({
    ok: false,
    step: "scan",
    cause: "scan found 1 finding(s) at or above critical",
    fix: expect.any(String),
  });
  expect(h.calls).toEqual(["resolve", "scan"]);
  expect(h.calls.filter((name) => name === "publish")).toHaveLength(0);
  expect(h.calls.filter((name) => name === "sign")).toHaveLength(0);
});

test("scanFailOn sets the lowest severity that refuses", async () => {
  const high = harness({ findings: ["high"] });
  expect(
    await planImageImport(
      importOf(high.ports, { policy: { scanFailOn: "high", requireSbom: true } }),
    ),
  ).toMatchObject({ ok: false, step: "scan" });
  const medium = harness({ findings: ["medium"] });
  expect(
    await planImageImport(
      importOf(medium.ports, { policy: { scanFailOn: "high", requireSbom: true } }),
    ),
  ).toMatchObject({ ok: true });
});

test("scanFailOn none allows findings of every severity", async () => {
  const h = harness({ findings: ["critical", "high", "unknown"] });
  const result = await planImageImport(
    importOf(h.ports, { policy: { scanFailOn: "none", requireSbom: true } }),
  );
  expect(result).toMatchObject({ ok: true });
  expect(h.calls).toEqual(["resolve", "scan", "sbom", "sign", "publish"]);
});

test("an invalid connection is refused before any port is called", async () => {
  const h = harness();
  const result = await planImageImport(
    importOf(h.ports, { connection: { kind: "ghcr", endpoint: "http://ghcr.io" } }),
  );
  expect(result).toMatchObject({ ok: false, step: "validate" });
  expect(h.calls).toEqual([]);
});

test("a failing SBOM refuses before sign and publish", async () => {
  const h = harness({ fail: "sbom" });
  const result = await planImageImport(importOf(h.ports));
  expect(result).toMatchObject({ ok: false, step: "sbom" });
  expect(h.calls).toEqual(["resolve", "scan", "sbom"]);
  expect(h.signed).toEqual([]);
});

test("a failing publish is reported at the publish step", async () => {
  const h = harness({ fail: "publish" });
  const result = await planImageImport(importOf(h.ports));
  expect(result).toMatchObject({ ok: false, step: "publish", fix: expect.any(String) });
  expect(h.calls).toEqual(["resolve", "scan", "sbom", "sign", "publish"]);
});
