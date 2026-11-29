// The run directory of one import (T092). crane writes the registry login into it (DOCKER_CONFIG), so it is removed when
// the run ends. A signal (SIGINT, SIGTERM) skips the finally block, so the signal handler removes it too. SIGKILL cannot
// be caught: the workflow's always() step removes the same path (.github/workflows/import-image.yml).
// The name is fixed so that step can find it. One run per runner: this holds only when the runner is registered with
// --ephemeral (docs/operations/ci.md, manual step 6). The label `ephemeral` alone does not make it so.
import { rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";

export const RUN_DIR_NAME = "import-image-run";

// Clears a leftover directory from an earlier run on the same machine, then creates an empty one readable by its owner only.
export const createRunDir = async (base: string): Promise<string> => {
  const root = `${base}/${RUN_DIR_NAME}`;
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { mode: 0o700 });
  return root;
};

// Synchronous on purpose: a signal handler that waits on an async removal can hang, and a second signal would start
// another removal. The removal is done when this returns.
export const removeRunDir = (root: string): void => rmSync(root, { recursive: true, force: true });

// Removes the run directory and reports a failure on stderr. It never throws, so the caller's exit status stands. The
// message names the cause (a path, an errno), never a credential.
export const removeRunDirOrReport = (
  root: string,
  remove: (root: string) => void = removeRunDir,
): void => {
  try {
    remove(root);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    process.stderr.write(`import-image: could not remove the run directory: ${cause}\n`);
  }
};

// Exit codes of a process stopped by a signal: 128 plus the signal number.
const EXIT_CODE: Readonly<Record<"SIGINT" | "SIGTERM", number>> = { SIGINT: 130, SIGTERM: 143 };

// The handler for a stop signal: the run directory goes first, then the process exits with the signal's code, whether
// the removal worked or not. A failed removal is reported on stderr and the workflow's always() step removes the
// directory after the job. exit and remove are passed in, so a test can call the handler without stopping the test
// process or touching the disk. The handler is synchronous and calls remove exactly once.
export const onStopSignal =
  (root: string, exit: (code: number) => void, remove: (root: string) => void = removeRunDir) =>
  (signal: "SIGINT" | "SIGTERM"): void => {
    try {
      removeRunDirOrReport(root, remove);
    } finally {
      exit(EXIT_CODE[signal]);
    }
  };
