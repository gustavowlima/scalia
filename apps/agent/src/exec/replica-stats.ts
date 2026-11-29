// The resource counters of one replica (ADR-034, T079), for the replica.stats query. A replica runs as the systemd unit
// `<replicaId>.service` (Quadlet), so its cgroup is that unit's: the counters there are hierarchical and include the container
// Podman nests below it. CPU, memory and I/O come from cgroup v2 files; restarts from systemd's NRestarts.
import type { ReplicaStats, ReplicaStatsQuery } from "@scalia/contracts";
import { Effect, FileSystem } from "effect";
import { CommandRunner } from "@/exec/command";

export const CGROUP_SLICE = "/sys/fs/cgroup/system.slice";

export type ReplicaStatsRefusal = { readonly cause: string; readonly fix: string };

// Pure: the key/value lines of cgroup v2 flat files (cpu.stat).
const field = (text: string, key: string): number | undefined => {
  for (const line of text.split("\n")) {
    const [name, value] = line.trim().split(/\s+/);
    if (name === key && value !== undefined && /^\d+$/.test(value)) return Number(value);
  }
  return undefined;
};

// Pure: CPU time in seconds from cpu.stat's usage_usec.
export const parseCpuStat = (text: string): number | undefined => {
  const usec = field(text, "usage_usec");
  return usec === undefined ? undefined : usec / 1_000_000;
};

// Pure: bytes read and written, summed over the devices of io.stat ("8:0 rbytes=1 wbytes=2 ..."). An empty file is 0.
export const parseIoStat = (text: string): { readonly read: number; readonly write: number } => {
  let read = 0;
  let write = 0;
  for (const line of text.split("\n")) {
    for (const pair of line.trim().split(/\s+/).slice(1)) {
      const [key, value] = pair.split("=");
      if (value === undefined || !/^\d+$/.test(value)) continue;
      if (key === "rbytes") read += Number(value);
      if (key === "wbytes") write += Number(value);
    }
  }
  return { read, write };
};

// Pure: one non-negative integer on its own (memory.current, systemctl show --value NRestarts).
export const parseCount = (text: string): number | undefined => {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
};

const unreadable = (replicaId: string, what: string): ReplicaStatsRefusal => ({
  cause: `the ${what} of replica ${replicaId} could not be read from ${CGROUP_SLICE}/${replicaId}.service`,
  fix: "check that the replica runs on this VM (systemctl status <replica>.service) and that cgroup v2 is mounted",
});

export const readReplicaStats = (
  query: ReplicaStatsQuery,
): Effect.Effect<ReplicaStats, ReplicaStatsRefusal, FileSystem.FileSystem | CommandRunner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    const id = query.replicaId;
    const dir = `${CGROUP_SLICE}/${id}.service`;
    const read = (file: string) =>
      fs.readFileString(`${dir}/${file}`).pipe(Effect.mapError(() => unreadable(id, file)));
    const [cpuText, memoryText, ioText, shown] = yield* Effect.all(
      [
        read("cpu.stat"),
        read("memory.current"),
        read("io.stat"),
        runner.run(["systemctl", "show", "-p", "NRestarts", "--value", `${id}.service`]),
      ],
      { concurrency: "unbounded" },
    );
    const cpuSeconds = parseCpuStat(cpuText);
    const memoryBytes = parseCount(memoryText);
    const restarts = shown.exitCode === 0 ? parseCount(shown.output) : undefined;
    if (cpuSeconds === undefined) return yield* Effect.fail(unreadable(id, "cpu.stat usage_usec"));
    if (memoryBytes === undefined) return yield* Effect.fail(unreadable(id, "memory.current"));
    if (restarts === undefined)
      return yield* Effect.fail({
        cause: `systemctl show NRestarts of ${id}.service exited ${shown.exitCode}: ${shown.output.slice(0, 300)}`,
        fix: "check that the replica's unit exists on this VM (systemctl status <replica>.service)",
      });
    const io = parseIoStat(ioText);
    return { cpuSeconds, memoryBytes, ioReadBytes: io.read, ioWriteBytes: io.write, restarts };
  });
