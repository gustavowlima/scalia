import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  parseBootedAt,
  parseCpus,
  parseDiskMb,
  parseKernel,
  parseMemoryMb,
  parseOsRelease,
  probeCpus,
  probeHardware,
} from "@/exec/host-probe";
import { fakeHost } from "./support/fake-host";

const CPUINFO = "processor\t: 0\nmodel name\t: x\n\nprocessor\t: 1\nmodel name\t: x\n";
const MEMINFO = "MemTotal:       8388608 kB\nMemFree:        1000 kB\n";
const DF =
  "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 976490576 4 52428800 1% /var/lib/scalia\n";
const OS_RELEASE =
  'PRETTY_NAME="Ubuntu 24.04.1 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n';
const KERNEL = "6.8.0-48-generic\n";
const READABLE = {
  "/proc/cpuinfo": CPUINFO,
  "/proc/meminfo": MEMINFO,
  "/dev/kvm": "",
  "/etc/os-release": OS_RELEASE,
};

test("parsers read processors, MemTotal in MB, the available disk blocks and the operating system", () => {
  expect(parseCpus(CPUINFO)).toBe(2);
  expect(parseMemoryMb(MEMINFO)).toBe(8192);
  expect(parseDiskMb(DF)).toBe(51200);
  expect(parseOsRelease(OS_RELEASE)).toEqual({ id: "ubuntu", version: "24.04" });
  // A rolling distribution has no VERSION_ID; spec os-agnostic-hosts.
  expect(parseOsRelease("ID=arch\n")).toEqual({ id: "arch", version: "" });
  expect(parseKernel(KERNEL)).toBe("6.8.0-48-generic");
});

test("parsers return undefined when a source does not have the expected shape", () => {
  expect(parseCpus("model name : x\n")).toBeUndefined();
  expect(parseMemoryMb("MemFree: 1 kB\n")).toBeUndefined();
  expect(parseDiskMb("Filesystem\n")).toBeUndefined();
  expect(parseOsRelease('NAME="Something"\n')).toBeUndefined();
  expect(parseKernel("")).toBeUndefined();
});

test("the probe reads the hardware and the operating system, running each command as an argv array", async () => {
  const host = fakeHost(
    (args) => ({ exitCode: 0, output: args[0] === "df" ? DF : KERNEL }),
    READABLE,
  );
  const probed = await Effect.runPromise(probeHardware.pipe(Effect.provide(host.layer)));
  expect(probed).toEqual({
    os: { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" },
    hardware: { kvm: true, vtpm: false, cpus: 2, memoryMb: 8192, diskMb: 51200 },
  });
  expect(host.calls.map((args) => args.join(" ")).sort()).toEqual([
    "df -Pk /var/lib/scalia",
    "uname -r",
  ]);
});

test("the probe refuses naming the field whose command exits non-zero", async () => {
  const host = fakeHost(
    (args) => ({ exitCode: args[0] === "uname" ? 1 : 0, output: args[0] === "df" ? DF : "denied" }),
    READABLE,
  );
  const field = await Effect.runPromise(
    probeHardware.pipe(
      Effect.match({ onFailure: (error) => error.field, onSuccess: () => "ok" }),
      Effect.provide(host.layer),
    ),
  );
  expect(field).toBe("kernel");
});

test("the probe refuses naming the field whose file has no processors", async () => {
  const host = fakeHost((args) => ({ exitCode: 0, output: args[0] === "df" ? DF : KERNEL }), {
    "/proc/meminfo": MEMINFO,
  });
  const field = await Effect.runPromise(
    probeHardware.pipe(
      Effect.match({ onFailure: (error) => error.field, onSuccess: () => "ok" }),
      Effect.provide(host.layer),
    ),
  );
  expect(field).toBe("cpus");
});

// T047: the boot time is now minus /proc/uptime; an unreadable uptime is null, never a failed probe.
test("the boot time is read from /proc/uptime", () => {
  expect(parseBootedAt("3600.25 7000.00\n", new Date("2026-11-29T04:00:00.000Z"))).toBe(
    "2026-11-29T02:59:59.750Z",
  );
  expect(parseBootedAt("", new Date())).toBeNull();
});

// The count a pgBackRest config needs (spec 005-database-backup-reliability, FR-003). It never refuses: a backup that cannot read the
// processors still runs, with one process, which is always safe.
test("probeCpus reads the processors of the host and falls back to one when it cannot @005-database-backup-reliability @FR-003", async () => {
  const count = (fake: ReturnType<typeof fakeHost>) =>
    Effect.runPromise(probeCpus.pipe(Effect.provide(fake.layer)));
  expect(await count(fakeHost(undefined, { "/proc/cpuinfo": CPUINFO }))).toBe(2);
  expect(await count(fakeHost())).toBe(1);
  expect(await count(fakeHost(undefined, { "/proc/cpuinfo": "nothing to count\n" }))).toBe(1);
});
