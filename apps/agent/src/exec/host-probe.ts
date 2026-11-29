// Host probe for the registration and boot report (T073). Reads the hardware and the booted OS image digest from
// standard Linux sources. It runs in agent-exec: the probe reads /proc and runs df and bootc, which agent-net does not
// run (ADR-007). agent-net asks for the result over the exec socket. Nothing here writes.

import { type Capabilities, OS_DIGEST } from "@scalia/contracts";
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

// bootc status --json names the digest of the image the host booted from.
export const parseOsDigest = (bootcStatus: string): string | undefined => {
  try {
    const raw: unknown = JSON.parse(bootcStatus);
    const digest = (raw as { status?: { booted?: { image?: { imageDigest?: unknown } } } }).status
      ?.booted?.image?.imageDigest;
    return typeof digest === "string" && OS_DIGEST.test(digest) ? digest : undefined;
  } catch {
    return undefined;
  }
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

// The probe is a fixed set of independent reads, so they run together.
export const probeHardware: Effect.Effect<
  { readonly osDigest: string; readonly hardware: typeof Capabilities.Type },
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
    osDigest: run(["bootc", "status", "--json"], "osDigest").pipe(
      Effect.flatMap((out) =>
        required(
          parseOsDigest(out),
          "osDigest",
          "bootc status must name the booted image digest as sha256:<64 hex>",
        ),
      ),
    ),
  },
  { concurrency: "unbounded" },
).pipe(
  Effect.map(({ kvm, vtpm, cpus, memoryMb, diskMb, osDigest }) => ({
    osDigest,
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
    caddy: versionOf(["caddy", "version"]),
  },
  { concurrency: "unbounded" },
);
