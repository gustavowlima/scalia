import { describe, expect, test } from "bun:test";
import { type PlanInput, planInit } from "@/init/plan";
import { combineKek, InitError, splitKek } from "@/init/shamir";

const kekOf = (length = 32): Uint8Array =>
  crypto.getRandomValues(new Uint8Array(new ArrayBuffer(length)));

const pick = (shares: readonly Uint8Array[], i: number): Uint8Array => {
  const share = shares[i];
  if (share === undefined) throw new Error(`test setup: no share at ${i}`);
  return share;
};

// Returns the refusal code, or fails the test when the call does not refuse.
const refusal = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof InitError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal, the call succeeded");
};

const validPlan: PlanInput = {
  organization: "Acme",
  adminEmail: "ana@example.com",
  rootCaCommonName: "Scalia Root CA",
  rootCaDir: "/media/offline",
  agentCaCert: "/etc/scalia/agent-ca.pem",
  agentCaKey: "/etc/scalia/agent-ca.key",
  shareHolders: ["Ana", "Bruno", "Carla"],
  threshold: 2,
  kekFile: "/var/lib/scalia/kek",
};

// Walks every leaf of the plan and reports any typed-array value (key bytes).
const containsBytes = (value: unknown): boolean => {
  if (value instanceof Uint8Array) return true;
  if (Array.isArray(value)) return value.some(containsBytes);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some(containsBytes);
  }
  return false;
};

describe("splitKek and combineKek", () => {
  test("any threshold-sized subset rebuilds the same KEK", async () => {
    const kek = kekOf();
    const shares = await splitKek(kek, { threshold: 3, shares: 5 });
    expect(shares).toHaveLength(5);

    const subsets = [
      [0, 1, 2],
      [4, 2, 0],
      [1, 3, 4],
    ];
    for (const subset of subsets) {
      const rebuilt = await combineKek(subset.map((i) => pick(shares, i)));
      expect(rebuilt.toBase64()).toBe(kek.toBase64());
    }
  });

  test("combining fewer shares than the threshold is refused", async () => {
    const shares = await splitKek(kekOf(), { threshold: 3, shares: 5 });
    const code = await refusal(() => combineKek([pick(shares, 0), pick(shares, 1)]));
    expect(code).toBe("TOO_FEW_SHARES");
  });

  test("a duplicate share index is refused", async () => {
    const shares = await splitKek(kekOf(), { threshold: 2, shares: 3 });
    const first = pick(shares, 0);
    const code = await refusal(() => combineKek([first, first]));
    expect(code).toBe("DUPLICATE_INDEX");
  });

  test("a 31-byte KEK is refused", async () => {
    const code = await refusal(() => splitKek(kekOf(31), { threshold: 2, shares: 3 }));
    expect(code).toBe("KEK_LENGTH");
  });

  test("threshold below 2 and shares below threshold are refused", async () => {
    const kek = kekOf();
    expect(await refusal(() => splitKek(kek, { threshold: 1, shares: 3 }))).toBe(
      "THRESHOLD_TOO_LOW",
    );
    expect(await refusal(() => splitKek(kek, { threshold: 3, shares: 2 }))).toBe(
      "SHARES_OUT_OF_RANGE",
    );
  });
});

describe("planInit", () => {
  test("lists the steps in order, ending with one print step per holder", () => {
    const plan = planInit(validPlan);
    expect(plan.threshold).toBe(2);
    expect(plan.shares).toBe(3);
    // Before T021 created the CA in the run, the first two steps were the operator's "generate-root-ca-key" and
    // "create-root-certificate".
    expect(plan.steps.map((step) => step.kind)).toEqual([
      "create-agent-ca",
      "generate-kek",
      "split-kek",
      "write-kek-file",
      "create-first-admin",
      "print-share",
      "print-share",
      "print-share",
    ]);
    expect(
      plan.steps.slice(5).map((step) => (step.kind === "print-share" ? step.holder : "")),
    ).toEqual(["Ana", "Bruno", "Carla"]);
  });

  test("the KEK file step carries the path from the input", () => {
    expect(planInit(validPlan).steps).toContainEqual({
      kind: "write-kek-file",
      path: "/var/lib/scalia/kek",
    });
  });

  test("the CA step carries the root name and the three paths", () => {
    expect(planInit(validPlan).steps[0]).toEqual({
      kind: "create-agent-ca",
      rootCommonName: "Scalia Root CA",
      rootDir: "/media/offline",
      certPath: "/etc/scalia/agent-ca.pem",
      keyPath: "/etc/scalia/agent-ca.key",
    });
  });

  test("an empty root CA directory is refused", async () => {
    expect(await refusal(() => planInit({ ...validPlan, rootCaDir: "" }))).toBe("EMPTY_FIELD");
  });

  test("an empty KEK file path is refused", async () => {
    expect(await refusal(() => planInit({ ...validPlan, kekFile: " " }))).toBe("EMPTY_FIELD");
  });

  test("the plan holds no key bytes", () => {
    expect(containsBytes(planInit(validPlan))).toBe(false);
  });

  test("duplicate share holders are refused, ignoring case and spaces", async () => {
    const code = await refusal(() => planInit({ ...validPlan, shareHolders: ["Ana", " ana "] }));
    expect(code).toBe("DUPLICATE_HOLDER");
  });

  test("threshold 1 is refused", async () => {
    expect(await refusal(() => planInit({ ...validPlan, threshold: 1 }))).toBe("THRESHOLD_TOO_LOW");
  });

  test("fewer holders than the threshold is refused", async () => {
    expect(
      await refusal(() => planInit({ ...validPlan, shareHolders: ["Ana"], threshold: 2 })),
    ).toBe("HOLDERS_BELOW_THRESHOLD");
  });

  // Bug init-admin-email-sign-in: init accepted admin@scalia.e2e, and Better Auth's sign-in refuses it (INVALID_EMAIL), so the
  // first administrator could never sign in. The top-level domain must be letters, as the sign-in requires.
  test("an admin email the sign-in would refuse is refused before anything is written", async () => {
    expect(await refusal(() => planInit({ ...validPlan, adminEmail: "admin@scalia.e2e" }))).toBe(
      "INVALID_ADMIN_EMAIL",
    );
  });

  test("an invalid admin email is refused", async () => {
    expect(await refusal(() => planInit({ ...validPlan, adminEmail: "ana at example" }))).toBe(
      "INVALID_ADMIN_EMAIL",
    );
  });
});
