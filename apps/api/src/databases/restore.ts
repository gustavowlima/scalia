// Point-in-time restore into a new instance (ADR-029, ADR-030, FR-052). Pure: the database driver is a port.
// The phases come from the domain RestoreStatus machine. "resumable" and "idempotent" are properties of the
// runner below, not phases.
import { canTransition, RestoreStatus } from "@scalia/domain";
import { Effect } from "effect";
import type { Result } from "@/domains/custom";

// PROPOSAL: how far back a restore may reach. Change this value only.
export const RESTORE_RETENTION_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type RestorePhase = keyof typeof RestoreStatus;

export type RestoreJob = {
  readonly id: string;
  readonly instanceId: string;
  readonly pointInTime: Date;
  readonly phase: RestorePhase;
  // Phases already applied. A step listed here is never run again.
  readonly completed: ReadonlyArray<RestorePhase>;
};

export type RestoreDriver = {
  // restoring: pgBackRest restores into the new instance at pointInTime
  readonly restore: (instanceId: string, pointInTime: Date) => Promise<void>;
  // validating: true when the new instance passes its checks
  readonly validate: (instanceId: string) => Promise<boolean>;
  // switched: point the environment at the new instance
  readonly switchTo: (instanceId: string) => Promise<void>;
  // discarded: remove the new instance
  readonly discard: (instanceId: string) => Promise<void>;
};

// The switch needs an explicit confirmation from a named person. Nothing else sets confirmed.
export type SwitchConfirmation = { readonly confirmed: true; readonly by: string };

export type RestoreStepOutcome =
  | { readonly ok: true; readonly job: RestoreJob; readonly applied: boolean }
  | {
      readonly ok: false;
      readonly job: RestoreJob;
      readonly cause: string;
      readonly fix: string;
      // The raw error text of a step that threw. It is kept for the operator and never part of cause or fix.
      readonly detail?: string;
    };

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The interval with no WAL in the repository after a drop (spec 005-database-backup-reliability, FR-020, data-model.md): from the
// first dropped segment until a full backup finished after it. Open while `to` is null. A point in time inside it cannot be restored:
// the WAL that would carry the database to it is not in the repository.
export type WalGap = { readonly from: Date | null; readonly to: Date | null };

// The interval of a database record, as dates.
export const walGapOf = (record: {
  readonly walGapFrom?: string | null | undefined;
  readonly walGapTo?: string | null | undefined;
}): WalGap => ({
  from: record.walGapFrom ? new Date(record.walGapFrom) : null,
  to: record.walGapTo ? new Date(record.walGapTo) : null,
});

// Checks the point in time against now, the retention window and the interval with no WAL. Both bounds of the window are inclusive;
// the interval holds its start and not its end, because the WAL is missing from the first dropped segment until the full backup ends.
export const restoreAt = (
  pointInTime: Date,
  now: Date,
  retentionDays: number = RESTORE_RETENTION_DAYS,
  walGap?: WalGap,
): Result<Date> => {
  if (Number.isNaN(pointInTime.getTime()))
    return refuse(
      "point in time is not a valid date",
      "Send an ISO 8601 timestamp, for example 2026-11-26T10:00:00Z",
    );
  if (!Number.isFinite(retentionDays) || retentionDays <= 0)
    return refuse(
      "retention window must be a positive number of days",
      "Use a retention of at least 1 day",
    );
  if (pointInTime.getTime() > now.getTime())
    return refuse(
      `point in time ${pointInTime.toISOString()} is after now ${now.toISOString()}`,
      "Choose a point in time at or before now",
    );
  const earliest = new Date(now.getTime() - retentionDays * DAY_MS);
  if (pointInTime.getTime() < earliest.getTime())
    return refuse(
      `point in time ${pointInTime.toISOString()} is outside the ${retentionDays} day retention window`,
      `Choose a point in time after ${earliest.toISOString()}`,
    );
  if (
    walGap?.from != null &&
    pointInTime.getTime() >= walGap.from.getTime() &&
    (walGap.to === null || pointInTime.getTime() < walGap.to.getTime())
  ) {
    const from = walGap.from.toISOString();
    return refuse(
      `point in time ${pointInTime.toISOString()} is inside the interval with no WAL, from ${from} until ${walGap.to?.toISOString() ?? "the next full backup"}: the storage could not be reached and the WAL was dropped`,
      walGap.to === null
        ? `Choose a point in time before ${from}, or run a full backup and choose one after it`
        : `Choose a point in time before ${from}, or at or after ${walGap.to.toISOString()}`,
    );
  }
  return { ok: true, value: pointInTime };
};

export const createRestoreJob = (input: {
  readonly id: string;
  readonly instanceId: string;
  readonly pointInTime: Date;
  readonly now: Date;
  readonly retentionDays?: number | undefined;
  readonly walGap?: WalGap | undefined;
}): Result<RestoreJob> => {
  const checked = restoreAt(input.pointInTime, input.now, input.retentionDays, input.walGap);
  if (!checked.ok) return checked;
  return {
    ok: true,
    value: {
      id: input.id,
      instanceId: input.instanceId,
      pointInTime: checked.value,
      phase: "pending",
      completed: [],
    },
  };
};

const isConfirmed = (confirmation: SwitchConfirmation | undefined): boolean =>
  confirmation?.confirmed === true && confirmation.by.trim() !== "";

// Runs the driver action for the target phase. Returns false when the driver reports a failed validation.
const runAction = async (
  job: RestoreJob,
  to: RestorePhase,
  driver: RestoreDriver,
): Promise<boolean> => {
  switch (to) {
    case "restoring":
      await driver.restore(job.instanceId, job.pointInTime);
      return true;
    case "validating":
      return driver.validate(job.instanceId);
    case "switched":
      await driver.switchTo(job.instanceId);
      return true;
    case "discarded":
      await driver.discard(job.instanceId);
      return true;
    case "pending":
    case "awaiting_confirmation":
      return true;
  }
};

// Applies one step. A failed step leaves the job in its current phase, so a later call resumes it.
// A step already in job.completed returns ok with applied false and calls no driver method.
export const applyRestoreStep = async (
  job: RestoreJob,
  to: RestorePhase,
  driver: RestoreDriver,
  confirmation?: SwitchConfirmation,
): Promise<RestoreStepOutcome> => {
  if (job.completed.includes(to)) return { ok: true, job, applied: false };
  if (!canTransition(RestoreStatus, job.phase, to))
    return {
      ok: false,
      job,
      cause: `cannot move the restore from ${job.phase} to ${to}`,
      fix: "Follow pending, restoring, validating, awaiting_confirmation, then switched or discarded",
    };
  if (to === "switched" && !isConfirmed(confirmation))
    return {
      ok: false,
      job,
      cause:
        "the switch needs an explicit confirmation; the restore stays in awaiting_confirmation",
      fix: "Confirm the switch with confirmed: true and the name of the person who confirmed it",
    };

  let valid: boolean;
  try {
    valid = await runAction(job, to, driver);
  } catch (error) {
    const detail = messageOf(error);
    // Promise boundary: applyRestoreStep is async, so the Effect log runs here. The log names the error class only; the raw text stays in the outcome detail.
    const name = error instanceof Error ? error.name : "non-Error value";
    await Effect.runPromise(
      Effect.logError(
        `restore step ${to} stopped with an error (${name}); the outcome detail has the text`,
      ),
    );
    return {
      ok: false,
      job,
      cause: `step ${to} failed`,
      fix: `Run the step again; the job stays in ${job.phase} and resumes from there`,
      detail,
    };
  }
  // The job moves to validating, where the validation failed, so it can be discarded or validated again.
  if (!valid)
    return {
      ok: false,
      job: { ...job, phase: to },
      cause: "validation failed on the restored instance",
      fix: "Discard the restore and run it again from a different point in time",
    };

  return {
    ok: true,
    applied: true,
    job: { ...job, phase: to, completed: [...job.completed, to] },
  };
};

// Continues a job from the phase it stopped in: the automatic steps run in order, and each step already in
// job.completed is skipped. The job stops at awaiting_confirmation, because the switch is a person's decision.
export const resumeRestoreJob = async (
  job: RestoreJob,
  driver: RestoreDriver,
): Promise<RestoreStepOutcome> => {
  let current = job;
  for (const to of ["restoring", "validating", "awaiting_confirmation"] as const) {
    const outcome = await applyRestoreStep(current, to, driver);
    if (!outcome.ok) return outcome;
    current = outcome.job;
  }
  return { ok: true, applied: true, job: current };
};
