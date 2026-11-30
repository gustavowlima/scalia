// The cap on the WAL a managed database may have waiting to be archived (spec 005-database-backup-reliability, FR-015). Without a cap an
// object store that stays down fills pg_wal and Postgres stops for good; pgBackRest's archive-push-queue-max drops the queue past it, so
// the database keeps serving and point-in-time restore is lost past that point until the next full backup (the panel raises an alert,
// FR-017). The numbers are pure; the one read, the free space, is on the boundary and never refuses.
import { Effect } from "effect";
import { CommandRunner } from "@/exec/command";

const MIB = 1024 ** 2;
// WAL segments are 16 MiB: a batch holds whole ones.
const SEGMENT_MIB = 16;
const MIN_MIB = 1024;
const MAX_MIB = 16 * 1024;

// A quarter of the free space of the volume, never below 1 GiB (a small disk still holds a few segments) and never above 16 GiB, in
// whole MiB. A free space that cannot be read, or makes no sense, gives the minimum: the safe side is a cap that bites early.
export const queueLimitMiB = (freeBytes: number | undefined): number => {
  if (freeBytes === undefined || !Number.isFinite(freeBytes) || freeBytes <= 0) return MIN_MIB;
  const quarter = Math.floor(freeBytes / 4 / MIB);
  return Math.min(MAX_MIB, Math.max(MIN_MIB, quarter));
};

// archive-push-batch-size: pgBackRest checks the cap only at the start of each asynchronous run, so a run that pushes everything ready
// can pass it by a lot. A quarter of the cap per run, in whole segments and at least one, keeps the overshoot small.
export const batchMiB = (limitMiB: number): number =>
  Math.max(SEGMENT_MIB, Math.floor(limitMiB / 4 / SEGMENT_MIB) * SEGMENT_MIB);

// `df -B1 --output=avail <path>`: a header line, then the free bytes.
export const parseFreeBytes = (output: string): number | undefined => {
  const value = output.trim().split("\n")[1]?.trim();
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
};

// The free bytes of the file system that holds `path`, or undefined when df cannot say. Never refuses: the caller falls back to the
// minimum cap.
export const freeBytesOf = (
  path: string,
): Effect.Effect<number | undefined, never, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const reply = yield* runner.run(["df", "-B1", "--output=avail", path]);
    return reply.exitCode === 0 ? parseFreeBytes(reply.output) : undefined;
  });

// Where Podman keeps the volumes of the database units (the rootful default).
export const VOLUMES_PATH = "/var/lib/containers";
