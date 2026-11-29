// Runs the init plan (T021). The plan (plan.ts) lists the steps, and each step runs through one port; the runner stops at
// the first failure. The CA files and the KEK file are written before the first administrator, and removed again when that
// administrator is not created, so a failed run leaves nothing that would refuse the rerun. Once the administrator exists the
// files are kept: rows are encrypted with that KEK.
//
// Key material: the KEK exists only in memory during the run. It leaves in two places only: the KEK file the panel reads
// at start (written once, mode 0400), and the shares handed to the printer, one per holder, once. Nothing is written to the
// repo or to a log. The ports are Promise-based: each one runs its Effect with Effect.runPromise, and a failure rejects
// with the error that carries its cause and fix.
import { Predicate } from "effect";
import type { InitPlan, InitStep } from "@/init/plan";

export type KeyBytes = Uint8Array<ArrayBuffer>;

export type InitPorts = {
  readonly splitKek: (
    kek: KeyBytes,
    options: { readonly threshold: number; readonly shares: number },
  ) => Promise<ReadonlyArray<Uint8Array>>;
  readonly createFirstAdmin: (input: {
    readonly organization: string;
    readonly email: string;
  }) => Promise<void>;
  // Writes the agent CA files and returns their paths.
  readonly createAgentCa: (
    step: Extract<InitStep, { readonly kind: "create-agent-ca" }>,
  ) => Promise<ReadonlyArray<string>>;
  readonly writeKekFile: (kek: KeyBytes, path: string) => Promise<void>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly printShare: (holder: string, share: Uint8Array) => void;
};

export type InitOutcome =
  | {
      readonly ok: true;
      readonly caFiles: ReadonlyArray<string>;
      readonly sharesPrinted: number;
    }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// A fresh 256-bit KEK from the platform CSPRNG.
export const newKek = (): KeyBytes => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));

// The cause and fix of a failed step. A typed error carries both; any other error keeps its message and gets the generic fix.
const failureOf = (error: unknown): { readonly cause: string; readonly fix: string } => {
  const cause =
    Predicate.hasProperty(error, "cause") && Predicate.isString(error.cause)
      ? error.cause
      : error instanceof Error
        ? error.message
        : String(error);
  if (Predicate.hasProperty(error, "fix") && Predicate.isString(error.fix))
    return { cause, fix: error.fix };
  return { cause, fix: "Read the cause above, then run init on a fresh install" };
};

// Runs the plan in order. Shares are printed only after the admin exists, so a run that stops early never prints a share for
// a KEK the panel does not hold.
export const runInit = async (
  plan: InitPlan,
  ports: InitPorts,
  newKey: () => KeyBytes = newKek,
): Promise<InitOutcome> => {
  let kek: KeyBytes | undefined;
  let shares: ReadonlyArray<Uint8Array> = [];
  let printed = 0;
  let caFiles: ReadonlyArray<string> = [];
  // Files this run wrote, removed when the run stops before the administrator exists.
  const written: string[] = [];
  let adminCreated = false;
  try {
    for (const step of plan.steps) {
      switch (step.kind) {
        case "create-agent-ca":
          caFiles = await ports.createAgentCa(step);
          written.push(...caFiles);
          break;
        case "generate-kek":
          kek = newKey();
          break;
        case "split-kek":
          // Invariant: planInit puts generate-kek before split-kek, so kek is set here.
          if (kek === undefined) throw new Error("the plan splits a KEK before it is generated");
          shares = await ports.splitKek(kek, { threshold: step.threshold, shares: step.shares });
          break;
        case "create-first-admin":
          await ports.createFirstAdmin({ organization: step.organization, email: step.email });
          adminCreated = true;
          break;
        case "write-kek-file":
          // Invariant: planInit puts generate-kek before write-kek-file, so kek is set here.
          if (kek === undefined)
            throw new Error("the plan writes a KEK file before it is generated");
          await ports.writeKekFile(kek, step.path);
          written.push(step.path);
          break;
        case "print-share": {
          // Invariant: planInit adds one print-share step per holder, in the order of the shares split-kek made.
          const share = shares[printed];
          if (share === undefined) throw new Error(`no share is left to print for ${step.holder}`);
          ports.printShare(step.holder, share);
          printed += 1;
          break;
        }
      }
    }
  } catch (error) {
    // Before the administrator, the files hold keys nothing uses yet, and they would refuse the rerun, so they are removed.
    // Best effort: the step's error is the one the operator reads. No share has been printed yet.
    if (!adminCreated)
      for (const path of written) await ports.removeFile(path).catch(() => undefined);
    return { ok: false, ...failureOf(error) };
  }
  return { ok: true, caFiles, sharesPrinted: printed };
};
