import { describe, expect, test } from "bun:test";
import { ClusterError, createCluster, type DesiredState } from "@/cluster";

const spec = { id: "vm-1", roles: ["worker"], kvm: true, memMb: 4096, cpu: 2 };

// Returns the ClusterError code thrown by fn, or undefined when fn does not throw one.
const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return error instanceof ClusterError ? error.code : undefined;
  }
  return undefined;
};

const desired = (version: number, count = 2): DesiredState => ({
  version,
  replicas: [{ releaseId: "rel-1", image: `sha256:${"a".repeat(64)}`, count }],
});

const setup = () => {
  let clock = 0;
  const cluster = createCluster({ now: () => clock });
  cluster.addVm(spec);
  return { cluster, advance: (ms: number) => (clock += ms) };
};

describe("version monotonicity", () => {
  test("a lower version is refused with cause and fix", () => {
    const { cluster } = setup();
    cluster.applyDesired("vm-1", desired(2));
    let caught: unknown;
    try {
      cluster.applyDesired("vm-1", desired(1));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClusterError);
    if (caught instanceof ClusterError) {
      expect(caught.code).toBe("stale_version");
      expect(caught.cause).toContain("older than stored version 2");
      expect(caught.fix).toContain("greater than 2");
    }
  });

  test("a new higher version is applied and stored", () => {
    const { cluster } = setup();
    expect(cluster.applyDesired("vm-1", desired(1))).toEqual({ status: "applied", version: 1 });
    expect(cluster.applyDesired("vm-1", desired(3))).toEqual({ status: "applied", version: 3 });
    expect(cluster.vms()[0]?.desiredVersion).toBe(3);
  });

  test("a non-integer or zero version is refused", () => {
    const { cluster } = setup();
    expect(() => cluster.applyDesired("vm-1", desired(0))).toThrow(ClusterError);
    expect(() => cluster.applyDesired("vm-1", desired(1.5))).toThrow(ClusterError);
  });
});

describe("idempotent re-apply", () => {
  test("the same version with the same content is a no-op", () => {
    const { cluster } = setup();
    cluster.applyDesired("vm-1", desired(1));
    expect(cluster.applyDesired("vm-1", desired(1))).toEqual({ status: "noop", version: 1 });
  });

  test("the same version with different content is a conflict", () => {
    const { cluster } = setup();
    cluster.applyDesired("vm-1", desired(1, 2));
    expect(codeOf(() => cluster.applyDesired("vm-1", desired(1, 3)))).toBe("conflicting_version");
  });
});

describe("unreachable after silence", () => {
  test("a VM silent for more than 60 s is classified unreachable", () => {
    const { cluster, advance } = setup();
    cluster.reportActual("vm-1");
    advance(60_000);
    expect(cluster.classify(60_000)[0]?.state).toBe("ready");
    advance(1);
    expect(cluster.classify(60_001)[0]?.state).toBe("unreachable");
  });

  test("reporting keeps a VM reachable", () => {
    const { cluster, advance } = setup();
    advance(50_000);
    cluster.reportActual("vm-1");
    advance(50_000);
    expect(cluster.classify(100_000)[0]?.state).toBe("ready");
  });
});

describe("reconnect and disconnect", () => {
  test("reportActual refuses while disconnected, and reconnect restores reporting", () => {
    const { cluster } = setup();
    cluster.applyDesired("vm-1", desired(1));
    cluster.disconnect("vm-1");
    expect(codeOf(() => cluster.reportActual("vm-1"))).toBe("disconnected");
    cluster.reconnect("vm-1");
    const replicas = cluster.reportActual("vm-1");
    expect(replicas).toHaveLength(2);
    expect(replicas[0]).toEqual({
      id: "vm-1-rel-1-1",
      releaseId: "rel-1",
      image: `sha256:${"a".repeat(64)}`,
      ip: "10.0.1.1",
    });
  });

  test("an unreachable VM returns to ready after it reports again", () => {
    const { cluster, advance } = setup();
    cluster.reportActual("vm-1");
    advance(61_000);
    cluster.classify(61_000);
    expect(cluster.vms()[0]?.state).toBe("unreachable");
    cluster.reportActual("vm-1");
    expect(cluster.vms()[0]?.state).toBe("ready");
  });
});

describe("crash", () => {
  test("a crashed VM stops answering and is classified unreachable later", () => {
    const { cluster, advance } = setup();
    cluster.reportActual("vm-1");
    cluster.removeVm("vm-1");
    expect(codeOf(() => cluster.reportActual("vm-1"))).toBe("crashed");
    advance(61_000);
    expect(cluster.classify(61_000)[0]?.state).toBe("unreachable");
    expect(cluster.vms()[0]?.crashed).toBe(true);
  });
});

describe("convergence", () => {
  test("reportActual converges to the last applied desired state in one step", () => {
    const { cluster } = setup();
    expect(cluster.reportActual("vm-1")).toEqual([]);
    cluster.applyDesired("vm-1", desired(1, 1));
    cluster.applyDesired("vm-1", desired(2, 3));
    expect(cluster.reportActual("vm-1")).toHaveLength(3);
  });

  test("unknown VM ids are refused", () => {
    const { cluster } = setup();
    expect(codeOf(() => cluster.reportActual("missing"))).toBe("unknown_vm");
  });
});
