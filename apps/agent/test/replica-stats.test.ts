import { expect, test } from "bun:test";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
import {
  CGROUP_SLICE,
  parseCount,
  parseCpuStat,
  parseIoStat,
  readReplicaStats,
} from "@/exec/replica-stats";
import { fakeCommandRunner } from "./support/fake-host";

const REPLICA = "0b4c2c1e-5f1a-4c3e-9d2b-7a6e5f4d3c2b-0";
const DIR = `${CGROUP_SLICE}/${REPLICA}.service`;

const files: Record<string, string> = {
  [`${DIR}/cpu.stat`]: "usage_usec 2500000\nuser_usec 2000000\nsystem_usec 500000\n",
  [`${DIR}/memory.current`]: "52428800\n",
  [`${DIR}/io.stat`]:
    "8:0 rbytes=4096 wbytes=1024 rios=1 wios=1\n253:0 rbytes=100 wbytes=50 rios=1 wios=1\n",
};

const fsWith = (contents: Record<string, string>) =>
  FileSystem.layerNoop({
    readFileString: (path) =>
      contents[path] === undefined
        ? Effect.fail(
            PlatformError.badArgument({
              module: "FileSystem",
              method: "readFileString",
              description: path,
            }),
          )
        : Effect.succeed(contents[path] ?? ""),
  });

const run = (contents: Record<string, string>, restarts: { exitCode: number; output: string }) => {
  const runner = fakeCommandRunner(() => restarts);
  return Effect.runPromise(
    readReplicaStats({ op: "replica.stats", replicaId: REPLICA }).pipe(
      Effect.provide(Layer.mergeAll(fsWith(contents), runner.layer)),
      Effect.result,
    ),
  ).then((result) => ({ result, calls: runner.calls }));
};

test("the cgroup files parse into seconds, bytes and a restart count", () => {
  expect(parseCpuStat(files[`${DIR}/cpu.stat`] ?? "")).toBe(2.5);
  expect(parseIoStat(files[`${DIR}/io.stat`] ?? "")).toEqual({ read: 4196, write: 1074 });
  expect(parseIoStat("")).toEqual({ read: 0, write: 0 });
  expect(parseCount("52428800\n")).toBe(52428800);
  expect(parseCount("max")).toBeUndefined();
});

test("replica.stats reads the replica unit's cgroup and its systemd restart count", async () => {
  const { result, calls } = await run(files, { exitCode: 0, output: "3\n" });
  expect(result._tag).toBe("Success");
  if (result._tag === "Success")
    expect(result.success).toEqual({
      cpuSeconds: 2.5,
      memoryBytes: 52428800,
      ioReadBytes: 4196,
      ioWriteBytes: 1074,
      restarts: 3,
    });
  expect(calls).toEqual([
    ["systemctl", "show", "-p", "NRestarts", "--value", `${REPLICA}.service`],
  ]);
});

test("a replica without a cgroup is refused with the path and a fix", async () => {
  const { result } = await run({}, { exitCode: 0, output: "0\n" });
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") {
    expect(result.failure.cause).toContain(DIR);
    expect(result.failure.fix.length).toBeGreaterThan(0);
  }
});

test("a unit systemd does not know is refused with its exit code", async () => {
  const { result } = await run(files, { exitCode: 1, output: "Unit not found" });
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") expect(result.failure.cause).toContain("exited 1");
});
