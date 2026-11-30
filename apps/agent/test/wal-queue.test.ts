import { expect, test } from "bun:test";
import { Effect } from "effect";
import { batchMiB, freeBytesOf, parseFreeBytes, queueLimitMiB } from "@/exec/wal-queue";
import { fakeHost } from "./support/fake-host";

// The cap on the WAL a database may have waiting to be archived (spec 005-database-backup-reliability, FR-015): a quarter of the free
// space of the volume, never below 1 GiB and never above 16 GiB. Past it pgBackRest drops the queue so Postgres never stops.
const GIB = 1024 ** 3;

test("the limit is a quarter of the free space, between 1 GiB and 16 GiB, in whole MiB @005-database-backup-reliability @FR-015", () => {
  expect(queueLimitMiB(8 * GIB)).toBe(2048);
  expect(queueLimitMiB(20 * GIB)).toBe(5120);
  // Below the minimum: a small disk still gets room for a few segments.
  expect(queueLimitMiB(2 * GIB)).toBe(1024);
  expect(queueLimitMiB(4 * GIB)).toBe(1024);
  // Above the maximum.
  expect(queueLimitMiB(64 * GIB)).toBe(16384);
  expect(queueLimitMiB(500 * GIB)).toBe(16384);
});

test("a free space that cannot be read, or makes no sense, gives the minimum @005-database-backup-reliability @FR-015", () => {
  for (const unknown of [undefined, Number.NaN, 0, -1, Number.POSITIVE_INFINITY])
    expect(queueLimitMiB(unknown)).toBe(1024);
});

test("a batch is a quarter of the limit in whole 16 MiB segments, and at least one @005-database-backup-reliability @FR-015", () => {
  expect(batchMiB(1024)).toBe(256);
  expect(batchMiB(2048)).toBe(512);
  expect(batchMiB(5120)).toBe(1280);
  expect(batchMiB(16384)).toBe(4096);
  // A limit that does not divide by 64 rounds the batch down to a segment.
  expect(batchMiB(1000)).toBe(240);
  // Never below one segment.
  expect(batchMiB(32)).toBe(16);
  expect(batchMiB(0)).toBe(16);
});

test("the free bytes come from the second line of df and nothing else counts @005-database-backup-reliability @FR-015", () => {
  expect(parseFreeBytes("      Avail\n 8589934592\n")).toBe(8589934592);
  expect(parseFreeBytes("Avail\n0\n")).toBe(0);
  for (const bad of ["", "Avail\n", "Avail\nabc\n", "Avail\n-5\n", "8589934592"])
    expect(parseFreeBytes(bad)).toBeUndefined();
});

test("the free space is asked of df for the path of the volumes, and a failing df gives none @005-database-backup-reliability @FR-015", async () => {
  const ok = fakeHost(() => ({ exitCode: 0, output: "Avail\n17179869184\n" }));
  expect(
    await Effect.runPromise(freeBytesOf("/var/lib/containers").pipe(Effect.provide(ok.layer))),
  ).toBe(17179869184);
  expect(ok.calls).toEqual([["df", "-B1", "--output=avail", "/var/lib/containers"]]);
  const broken = fakeHost(() => ({ exitCode: 1, output: "df: no such file" }));
  expect(
    await Effect.runPromise(freeBytesOf("/var/lib/containers").pipe(Effect.provide(broken.layer))),
  ).toBeUndefined();
});
