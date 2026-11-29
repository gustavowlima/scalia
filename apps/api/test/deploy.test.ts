import { describe, expect, spyOn, test } from "bun:test";
import {
  type EngineDeps,
  type ForwardStep,
  type OperationRecord,
  resume,
  runOnce,
  type StepOutcome,
} from "@/deploy/operation";
import { plan, type Replica } from "@/deploy/plan";
import { keepReleases, type ReleaseRef, rollbackTarget } from "@/deploy/release";

const OK: StepOutcome = { ok: true };
type StepName = ForwardStep | "rollback";

const harness = (outcomes: Partial<Record<StepName, StepOutcome>> = {}) => {
  const calls: Array<StepName> = [];
  const persisted: Array<OperationRecord> = [];
  const run = (name: StepName) => async (): Promise<StepOutcome> => {
    calls.push(name);
    return outcomes[name] ?? OK;
  };
  const deps: EngineDeps = {
    steps: {
      scaleNew: run("scaleNew"),
      awaitHealth: run("awaitHealth"),
      shiftTraffic: run("shiftTraffic"),
      rollback: run("rollback"),
    },
    ledger: new Map<string, StepOutcome>(),
    persist: async (record) => {
      persisted.push(record);
    },
  };
  return { calls, persisted, deps };
};

const fresh: OperationRecord = { id: "op-1", phase: "pending", completedSteps: [] };

describe("deploy operation engine", () => {
  test("legal transitions run pending to done in order", async () => {
    const { calls, persisted, deps } = harness();
    const result = await resume(fresh, deps);
    expect(result).toEqual({ ok: true, phase: "done" });
    expect(calls).toEqual(["scaleNew", "awaitHealth", "shiftTraffic"]);
    expect(persisted.at(-1)?.phase).toBe("done");
  });

  test("an illegal transition is refused with cause and fix, and no step runs", async () => {
    const { calls, deps } = harness();
    const result = await resume(
      { id: "op-2", phase: "shifting_traffic", completedSteps: [] },
      deps,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error._tag).toBe("IllegalTransition");
      expect(result.error.cause.length).toBeGreaterThan(0);
      expect(result.error.fix.length).toBeGreaterThan(0);
    }
    expect(calls).toEqual([]);
  });

  test("a repeated idempotency key returns the stored result without running the step again", async () => {
    const ledger = new Map<string, StepOutcome>();
    let runs = 0;
    const effect = async (): Promise<StepOutcome> => {
      runs += 1;
      return OK;
    };
    const first = await runOnce(ledger, "op-1:scaleNew", effect);
    const second = await runOnce(ledger, "op-1:scaleNew", effect);
    expect(second).toEqual(first);
    expect(runs).toBe(1);
  });

  test("resume after a crash skips the steps already completed", async () => {
    const { calls, deps } = harness();
    const result = await resume(
      { id: "op-3", phase: "health_wait", completedSteps: ["scaleNew"] },
      deps,
    );
    expect(result).toEqual({ ok: true, phase: "done" });
    expect(calls).toEqual(["awaitHealth", "shiftTraffic"]);
  });

  test("a health timeout moves the operation to rolled_back", async () => {
    const { calls, persisted, deps } = harness({
      awaitHealth: {
        ok: false,
        cause: "health check timed out after 60s",
        fix: "Check the app's health endpoint.",
      },
    });
    const result = await resume(fresh, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.phase).toBe("rolled_back");
      expect(result.error._tag).toBe("RolledBack");
    }
    expect(calls).toEqual(["scaleNew", "awaitHealth", "rollback"]);
    expect(persisted.at(-1)?.phase).toBe("rolled_back");
  });

  test("a failed rollback ends in rolled_back and asks for manual intervention", async () => {
    const { deps } = harness({
      awaitHealth: { ok: false, cause: "timeout", fix: "Check health." },
      rollback: { ok: false, cause: "VM unreachable", fix: "Reconnect the VM." },
    });
    const result = await resume(fresh, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.phase).toBe("rolled_back");
      expect(result.error._tag).toBe("ManualIntervention");
      expect(result.error.fix).toContain("by hand");
    }
  });
});

const release = (number: number, status: ReleaseRef["status"] = "superseded"): ReleaseRef => ({
  id: `r${number}`,
  number,
  status,
});

describe("release retention", () => {
  test("keeps the live release even when it is old", () => {
    const releases = Array.from({ length: 12 }, (_, i) =>
      release(i + 1, i + 1 === 1 ? "live" : "superseded"),
    );
    const { kept, deleted } = keepReleases(releases, 10);
    expect(kept.map((r) => r.id)).toContain("r1");
    expect(deleted.map((r) => r.id)).toEqual(["r2"]);
  });

  test("keeps a release that a running operation still references", () => {
    const releases = Array.from({ length: 12 }, (_, i) => release(i + 1));
    const { deleted } = keepReleases(releases, 10, ["r2"]);
    expect(deleted.map((r) => r.id)).toEqual(["r1"]);
  });

  test("rollback target skips releases that retention deleted", () => {
    const releases = Array.from({ length: 14 }, (_, i) =>
      release(i + 1, i + 1 === 5 ? "live" : "superseded"),
    );
    expect(rollbackTarget(releases, 5)).toMatchObject({ ok: true, release: { id: "r4" } });
    const { kept } = keepReleases(releases, 10);
    const choice = rollbackTarget(kept, 5);
    expect(choice.ok).toBe(false);
    if (!choice.ok) expect(choice.error._tag).toBe("NoRollbackTarget");
  });
});

describe("desired state plan", () => {
  const current: Array<Replica> = [
    { releaseNumber: 1, replicaId: "b" },
    { releaseNumber: 1, replicaId: "a" },
  ];
  const desired: Array<Replica> = [
    { releaseNumber: 2, replicaId: "b" },
    { releaseNumber: 2, replicaId: "a" },
  ];

  test("is deterministic for the same input, whatever the input order", () => {
    const first = plan(current, desired);
    expect(plan(current, desired)).toEqual(first);
    expect(plan([...current].reverse(), [...desired].reverse())).toEqual(first);
  });

  test("orders creates before removes", () => {
    const actions = plan(current, desired);
    expect(actions.map((a) => a.kind)).toEqual(["create", "create", "remove", "remove"]);
    expect(actions[0]).toEqual({ kind: "create", releaseNumber: 2, replicaId: "a" });
    expect(actions.at(-1)).toEqual({ kind: "remove", releaseNumber: 1, replicaId: "b" });
  });

  test("a replica that already matches produces no action", () => {
    expect(plan(desired, desired)).toEqual([]);
  });
});

test("a step that throws is rolled back with a fixed cause; the raw error stays on the ledger outcome", async () => {
  const { calls, deps } = harness();
  const ledger = new Map<string, StepOutcome>();
  const throwing: EngineDeps = {
    ...deps,
    ledger,
    steps: {
      ...deps.steps,
      awaitHealth: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.7:8080");
      },
    },
  };
  const result = await resume(fresh, throwing);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error._tag).toBe("RolledBack");
  expect(result.error.cause).toBe(
    "Step awaitHealth failed: the step stopped with an error before it reported an outcome",
  );
  expect(result.error.cause).not.toContain("ECONNREFUSED");
  expect(result.error.fix.length).toBeGreaterThan(0);
  expect(ledger.get("op-1:awaitHealth")).toMatchObject({
    ok: false,
    detail: "connect ECONNREFUSED 10.0.0.7:8080",
  });
  expect(calls).toEqual(["scaleNew", "rollback"]);
});

test("the raw error of a step that threw is logged through Effect, and the outcome keeps it", async () => {
  const { deps } = harness();
  const ledger = new Map<string, StepOutcome>();
  const throwing: EngineDeps = {
    ...deps,
    ledger,
    steps: {
      ...deps.steps,
      awaitHealth: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.9:8080");
      },
    },
  };
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    await resume(fresh, throwing);
  } finally {
    spy.mockRestore();
  }
  // The log names the error class only (telemetry-safe); the raw text stays in the outcome detail.
  expect(lines.some((line) => line.includes("connect ECONNREFUSED 10.0.0.9:8080"))).toBe(false);
  expect(lines.some((line) => line.includes("stopped with an error (Error)"))).toBe(true);
  const outcomes = [...ledger.values()];
  expect(
    outcomes.some(
      (outcome) => !outcome.ok && outcome.detail === "connect ECONNREFUSED 10.0.0.9:8080",
    ),
  ).toBe(true);
});
