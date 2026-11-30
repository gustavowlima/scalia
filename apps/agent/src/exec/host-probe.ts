// Host probe for the registration and boot report (T073). Reads the hardware and the host's operating system from standard
// Linux sources (/proc, df, /etc/os-release, uname), on any distribution (spec os-agnostic-hosts). It runs in agent-exec;
// agent-net asks for the result over the exec socket (ADR-007). Nothing here writes.

import type { Capabilities, HostOs } from "@scalia/contracts";
import { Data, Effect, FileSystem } from "effect";
import { CommandRunner } from "@/exec/command";

// ponytail: the disk the agent state lives on. A separate data disk needs its path in the agent config.
const STATE_DIR = "/var/lib/scalia";

export class ProbeRefused extends Data.TaggedError("ProbeRefused")<{
  readonly field: string;
  readonly cause: string;
  readonly fix: string;
}> {}

const refused = (field: string, cause: string, fix: string) =>
  new ProbeRefused({ field, cause, fix });

// Pure parsers. Each returns the value, or undefined when the source does not have the expected shape.

// One "processor" line per logical CPU in /proc/cpuinfo.
export const parseCpus = (cpuinfo: string): number | undefined => {
  const count = (cpuinfo.match(/^processor\s*:/gm) ?? []).length;
  return count > 0 ? count : undefined;
};

// MemTotal in /proc/meminfo is in kB; the report carries MB.
export const parseMemoryMb = (meminfo: string): number | undefined => {
  const kb = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m)?.[1];
  return kb === undefined ? undefined : Math.floor(Number(kb) / 1024);
};

// df -Pk prints 1024-byte blocks; column 4 is the space still available to the agent.
export const parseDiskMb = (dfOutput: string): number | undefined => {
  const available = dfOutput.trim().split("\n")[1]?.trim().split(/\s+/)[3];
  return available === undefined || !/^\d+$/.test(available)
    ? undefined
    : Math.floor(Number(available) / 1024);
};

// /etc/os-release (os-release(5)): ID and VERSION_ID, unquoted. ID is required; VERSION_ID is absent on a rolling distribution.
// A value outside the contract's characters is not reported: the field is display only.
const OS_ID = /^[a-z0-9._-]{1,64}$/;
const OS_VERSION = /^[A-Za-z0-9._~+-]{0,64}$/;
export const parseOsRelease = (
  text: string,
): { readonly id: string; readonly version: string } | undefined => {
  const field = (name: string) =>
    text
      .match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "");
  const id = field("ID");
  const version = field("VERSION_ID") ?? "";
  return id !== undefined && OS_ID.test(id) && OS_VERSION.test(version)
    ? { id, version }
    : undefined;
};

const KERNEL = /^[A-Za-z0-9._~+-]{1,128}$/;
export const parseKernel = (uname: string): string | undefined => {
  const kernel = uname.trim();
  return KERNEL.test(kernel) ? kernel : undefined;
};

const readFile = (path: string, field: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .readFileString(path)
      .pipe(
        Effect.mapError((error) =>
          refused(
            field,
            `could not read ${path}: ${error.message}`,
            `check that ${path} exists on this host`,
          ),
        ),
      );
  });

const run = (args: ReadonlyArray<string>, field: string) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const result = yield* runner.run(args);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        refused(
          field,
          `${args[0]} exited ${result.exitCode}: ${result.output}`,
          `check that ${args[0]} is installed for the agent user`,
        ),
      );
    return result.output;
  });

const required = <A>(
  value: A | undefined,
  field: string,
  fix: string,
): Effect.Effect<A, ProbeRefused> =>
  value === undefined
    ? Effect.fail(refused(field, `${field} could not be read from the host`, fix))
    : Effect.succeed(value);

const presence = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));
  });

// The processors of this host, for a setting that only needs a count (the pgBackRest process-max, spec
// 005-database-backup-reliability). Unlike probeHardware it never refuses: when /proc/cpuinfo cannot be read or lists none the
// answer is 1, the setting that is always safe for a backup.
export const probeCpus: Effect.Effect<number, never, FileSystem.FileSystem> = Effect.gen(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const cpuinfo = yield* fs.readFileString("/proc/cpuinfo").pipe(Effect.orElseSucceed(() => ""));
    return parseCpus(cpuinfo) ?? 1;
  },
);

// The probe is a fixed set of independent reads, so they run together.
export const probeHardware: Effect.Effect<
  { readonly os: HostOs; readonly hardware: typeof Capabilities.Type },
  ProbeRefused,
  FileSystem.FileSystem | CommandRunner
> = Effect.all(
  {
    kvm: presence("/dev/kvm"),
    vtpm: presence("/dev/tpmrm0"),
    cpus: readFile("/proc/cpuinfo", "cpus").pipe(
      Effect.flatMap((text) =>
        required(
          parseCpus(text),
          "cpus",
          "the host must list at least one processor in /proc/cpuinfo",
        ),
      ),
    ),
    memoryMb: readFile("/proc/meminfo", "memoryMb").pipe(
      Effect.flatMap((text) =>
        required(parseMemoryMb(text), "memoryMb", "the host must report MemTotal in /proc/meminfo"),
      ),
    ),
    diskMb: run(["df", "-Pk", STATE_DIR], "diskMb").pipe(
      Effect.flatMap((out) =>
        required(
          parseDiskMb(out),
          "diskMb",
          "df must print the available blocks of the state directory",
        ),
      ),
    ),
    release: readFile("/etc/os-release", "os").pipe(
      Effect.flatMap((text) =>
        required(
          parseOsRelease(text),
          "os",
          "the host must name its distribution with ID= in /etc/os-release",
        ),
      ),
    ),
    kernel: run(["uname", "-r"], "kernel").pipe(
      Effect.flatMap((out) =>
        required(parseKernel(out), "kernel", "uname -r must print the kernel release"),
      ),
    ),
  },
  { concurrency: "unbounded" },
).pipe(
  Effect.map(({ kvm, vtpm, cpus, memoryMb, diskMb, release, kernel }) => ({
    os: { ...release, kernel },
    hardware: { kvm, vtpm, cpus, memoryMb, diskMb },
  })),
);

// Best-effort host facts for the server detail (T047): when the host booted (/proc/uptime), and the podman and Caddy versions.
// A fact that cannot be read is null; it never fails the probe.
const firstVersion = (text: string): string | null =>
  text.match(/v?\d+\.\d+(?:\.\d+)?/)?.[0] ?? null;

export const parseBootedAt = (uptime: string, now: Date): string | null => {
  const token = uptime.trim().split(/\s+/)[0] ?? "";
  const seconds = Number(token);
  return token !== "" && Number.isFinite(seconds) && seconds >= 0
    ? new Date(now.getTime() - Math.round(seconds * 1000)).toISOString()
    : null;
};

const versionOf = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const result = yield* runner.run(args);
    return result.exitCode === 0 ? firstVersion(result.output) : null;
  });

export const probeFacts = Effect.all(
  {
    bootedAt: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const text = yield* fs.readFileString("/proc/uptime").pipe(Effect.orElseSucceed(() => ""));
      return parseBootedAt(text, new Date());
    }),
    podman: versionOf(["podman", "--version"]),
    // Caddy runs as a Podman service on an edge (spec os-agnostic-hosts); a worker has none, and reports null.
    caddy: versionOf(["podman", "exec", "scalia-caddy", "caddy", "version"]),
  },
  { concurrency: "unbounded" },
);
