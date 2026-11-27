import { type RestoreDriver, resumeRestoreJob } from "@/databases/restore";
import type { Store } from "@/rpc/store";

export type ResumeReport = {
  readonly resumed: ReadonlyArray<string>;
  readonly stopped: ReadonlyArray<{ readonly restoreId: string; readonly cause: string }>;
};

// Continues every open restore after a restart (T068). Each job's new phase is stored before the next job runs, so a
// second restart resumes from the same point and no completed step runs again.
export const resumeOpenRestores = async (
  store: Store,
  driver: RestoreDriver,
): Promise<ResumeReport> => {
  const resumed: Array<string> = [];
  const stopped: Array<{ restoreId: string; cause: string }> = [];
  for (const record of await store.restores.open()) {
    const outcome = await resumeRestoreJob(record.job, driver);
    await store.restores.put({ ...record, job: outcome.job });
    if (outcome.ok) resumed.push(record.id);
    else stopped.push({ restoreId: record.id, cause: outcome.cause });
  }
  return { resumed, stopped };
};
