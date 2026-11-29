// What one operation does on the host: files to write first, then argv arrays to run in order. A plan is data: the
// planner builds it from a validated operation, and the runner executes it.
export type PlanFile = {
  readonly path: string;
  readonly contents: string;
  // Permission bits for the file, which the runner creates fresh (an old file is removed first). A key is 0600.
  readonly mode?: number;
};

export type Plan = {
  readonly files: ReadonlyArray<PlanFile>;
  readonly commands: ReadonlyArray<ReadonlyArray<string>>;
  // The first command may fail with "File exists" when its object is already in place (bridge.apply): that is the
  // desired state. Any other failure still stops the operation.
  readonly firstMayExist?: boolean;
  // Files removed after the commands run, whether they succeed or not: a staged copy of a key lives only that long.
  readonly removeAfter?: ReadonlyArray<string>;
  // Paths removed recursively after the commands succeed (disk.wipe). A removal that fails stops the operation: a wipe
  // that left a file behind must say so.
  readonly removes?: ReadonlyArray<string>;
};
