import { describe, expect, test } from "bun:test";
import type { RunDeps, RunEnv } from "@/run";
import { runImport } from "@/run";
import { DIGEST, fakes, OTHER, REFERENCE, TARGET } from "./support/ports";

const KEY = new TextEncoder().encode(
  "-----BEGIN PUBLIC KEY-----\nexample\n-----END PUBLIC KEY-----\n",
);
const FINGERPRINT = new Bun.CryptoHasher("sha256").update(KEY).digest("hex");
const OTHER_FINGERPRINT = new Bun.CryptoHasher("sha256").update("another key").digest("hex");

const SIGNING_ENV: RunEnv = {
  COSIGN_PRIVATE_KEY: "test-private-key-value",
  COSIGN_PASSWORD: "test-cosign-password",
  ZOT_USERNAME: "test-zot-user",
  ZOT_PASSWORD: "test-zot-password",
};
const IMPORT = { reference: REFERENCE, target: TARGET, scanOnly: false };

type Overrides = {
  // undefined stands for a missing images/cosign.pub.
  readonly key?: Uint8Array | undefined;
  readonly expectedKey?: string | null;
  readonly ports?: RunDeps["ports"];
};

// Every effect of the run, recorded in one array: the key read, the trust copy and the login run through the same calls
// as the registry ports, so a test checks the whole order.
const deps = (calls: string[], overrides: Overrides = {}): RunDeps => {
  const port = fakes({}, [], calls).ports;
  const key = "key" in overrides ? overrides.key : KEY;
  return {
    ports: overrides.ports ?? (() => port),
    readPublicKey: async () => {
      calls.push("read key");
      return key;
    },
    trustKey: async () => {
      calls.push("trust key");
    },
    expectedKey: "expectedKey" in overrides ? (overrides.expectedKey ?? null) : FINGERPRINT,
  };
};

describe("the signing order: the key is checked before any login or copy", () => {
  test("a key with the wrong fingerprint is refused before the trust copy, the login, or any registry call", async () => {
    const calls: string[] = [];
    const result = await runImport(
      IMPORT,
      SIGNING_ENV,
      deps(calls, { expectedKey: OTHER_FINGERPRINT }),
    );
    expect(result).toMatchObject({ ok: false, step: "sign" });
    expect(calls).toEqual(["read key"]);
  });

  test("with no fingerprint set (the key ceremony has not run), every signing run is refused before the login", async () => {
    const calls: string[] = [];
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls, { expectedKey: null }));
    expect(result).toMatchObject({ ok: false, step: "sign" });
    expect(calls).toEqual(["read key"]);
  });

  test("a missing images/cosign.pub is refused before the login", async () => {
    const calls: string[] = [];
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls, { key: undefined }));
    expect(result).toMatchObject({ ok: false, step: "sign" });
    expect(calls).toEqual(["read key"]);
  });

  test("a missing signing key is refused before the key file is even read", async () => {
    const calls: string[] = [];
    const result = await runImport(
      IMPORT,
      { ...SIGNING_ENV, COSIGN_PRIVATE_KEY: undefined },
      deps(calls),
    );
    expect(result).toMatchObject({ ok: false, step: "sign" });
    expect(calls).toEqual([]);
  });

  test("a failed login refuses at copy, and nothing is copied or signed", async () => {
    const calls: string[] = [];
    const port = fakes(
      {
        login: async () => {
          throw new Error("registry login to zot.example.com failed (exit 1)");
        },
      },
      [],
      calls,
    ).ports;
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls, { ports: () => port }));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    expect(calls.some((call) => call.startsWith("copy") || call.startsWith("sign"))).toBe(false);
  });

  test("a scan refusal happens before any registry login, so a refused scan never logs in", async () => {
    const calls: string[] = [];
    const port = fakes(
      {},
      [{ id: "CVE-2026-0006", severity: "CRITICAL", fixed: true }],
      calls,
    ).ports;
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls, { ports: () => port }));
    expect(result).toMatchObject({ ok: false, step: "scan" });
    expect(calls).not.toContain("login");
    expect(calls.some((call) => call.startsWith("target") || call.startsWith("copy"))).toBe(false);
  });

  test("a valid key is trusted, then scanned, and logged in only after the gate, then copied, signed and verified, in that order", async () => {
    const calls: string[] = [];
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls));
    expect(result).toMatchObject({ ok: true, copied: true });
    expect(calls).toEqual([
      "read key",
      "trust key",
      `resolve ${REFERENCE}`,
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

  test("a target that holds another digest is refused before the copy, after the login", async () => {
    const calls: string[] = [];
    const port = fakes(
      {
        targetDigest: async (targetRef) => {
          calls.push(`target ${targetRef}`);
          return OTHER;
        },
      },
      [],
      calls,
    ).ports;
    const result = await runImport(IMPORT, SIGNING_ENV, deps(calls, { ports: () => port }));
    expect(result).toMatchObject({ ok: false, step: "copy" });
    // The whole run up to the refusal: key, gate, SBOM, login, then the target check, and no copy or signature.
    expect(calls).toEqual([
      "read key",
      "trust key",
      `resolve ${REFERENCE}`,
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
      "sbom",
      "login",
      `target ${TARGET}/alpine:3.20`,
    ]);
  });
});

describe("the scan-only run", () => {
  test("runs with no key: the scan runs, the key is never read, and sign is never called", async () => {
    const calls: string[] = [];
    const result = await runImport(
      { reference: REFERENCE, target: TARGET, scanOnly: true },
      {},
      deps(calls),
    );
    expect(result).toEqual({ ok: true, digest: DIGEST, findings: 0, packages: 14 });
    expect(calls).toEqual([
      `resolve ${REFERENCE}`,
      `index docker.io/library/alpine@${DIGEST}`,
      `scan docker.io/library/alpine@${DIGEST}`,
    ]);
    expect(calls.some((call) => call.startsWith("sign") || call.startsWith("login"))).toBe(false);
  });
});
