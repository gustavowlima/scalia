import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  parseBootedAt,
  parseCpus,
  parseDiskMb,
  parseMemoryMb,
  parseOsDigest,
  probeHardware,
} from "@/exec/host-probe";
import { fakeHost } from "./support/fake-host";

const DIGEST = `sha256:${"b".repeat(64)}`;
const CPUINFO = "processor\t: 0\nmodel name\t: x\n\nprocessor\t: 1\nmodel name\t: x\n";
const MEMINFO = "MemTotal:       8388608 kB\nMemFree:        1000 kB\n";
const DF =
  "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 976490576 4 52428800 1% /var/lib/scalia\n";
const BOOTC = JSON.stringify({ status: { booted: { image: { imageDigest: DIGEST } } } });
const READABLE = { "/proc/cpuinfo": CPUINFO, "/proc/meminfo": MEMINFO, "/dev/kvm": "" };

test("parsers read processors, MemTotal in MB, the available disk blocks and the booted digest", () => {
  expect(parseCpus(CPUINFO)).toBe(2);
  expect(parseMemoryMb(MEMINFO)).toBe(8192);
  expect(parseDiskMb(DF)).toBe(51200);
  expect(parseOsDigest(BOOTC)).toBe(DIGEST);
});

test("parsers return undefined when a source does not have the expected shape", () => {
  expect(parseCpus("model name : x\n")).toBeUndefined();
  expect(parseMemoryMb("MemFree: 1 kB\n")).toBeUndefined();
  expect(parseDiskMb("Filesystem\n")).toBeUndefined();
  expect(parseOsDigest("not json")).toBeUndefined();
  const shortDigest = JSON.stringify({
    status: { booted: { image: { imageDigest: "sha256:ab" } } },
  });
  expect(parseOsDigest(shortDigest)).toBeUndefined();
});

test("the probe reads the hardware and the booted digest, running each command as an argv array", async () => {
  const host = fakeHost(
    (args) => ({ exitCode: 0, output: args[0] === "df" ? DF : BOOTC }),
    READABLE,
  );
  const probed = await Effect.runPromise(probeHardware.pipe(Effect.provide(host.layer)));
  expect(probed).toEqual({
    osDigest: DIGEST,
    hardware: { kvm: true, vtpm: false, cpus: 2, memoryMb: 8192, diskMb: 51200 },
  });
  expect(host.calls.map((args) => args.join(" ")).sort()).toEqual([
    "bootc status --json",
    "df -Pk /var/lib/scalia",
  ]);
});

test("the probe refuses naming the field whose command exits non-zero", async () => {
  const host = fakeHost(
    (args) => ({ exitCode: args[0] === "bootc" ? 1 : 0, output: args[0] === "df" ? DF : "denied" }),
    READABLE,
  );
  const field = await Effect.runPromise(
    probeHardware.pipe(
      Effect.match({ onFailure: (error) => error.field, onSuccess: () => "ok" }),
      Effect.provide(host.layer),
    ),
  );
  expect(field).toBe("osDigest");
});

test("the probe refuses naming the field whose file has no processors", async () => {
  const host = fakeHost((args) => ({ exitCode: 0, output: args[0] === "df" ? DF : BOOTC }), {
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
