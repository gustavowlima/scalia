// Deploy operation engine (T039). A deploy moves through DeployPhase one step at a time.
// Each step is keyed for idempotency and each phase change is persisted, so a restarted panel
// resumes from the stored record without repeating a finished step.
// Plain TypeScript: the flow is a short sequence of injected async calls. The one Effect call is the log of a step's raw
// error (runOnce), which runs at that Promise boundary.
import { canTransition, DeployPhase as DeployPhaseMachine } from "@scalia/domain";
import { Effect } from "effect";

// Phases and transitions come from the domain state machine (packages/domain/src/states.ts).
export type DeployPhase = keyof typeof DeployPhaseMachine;

export type ForwardStep = "scaleNew" | "awaitHealth" | "shiftTraffic";

export type OperationRecord = {
  readonly id: string;
  readonly phase: DeployPhase;
  readonly completedSteps: ReadonlyArray<ForwardStep>;
};

// detail is the raw error text of a step that threw. It stays on the stored outcome for the operator and is never part
// of cause or fix, which are the only texts a screen shows.
export type StepOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string; readonly fix: string; readonly detail?: string };

export type Steps = Readonly<Record<ForwardStep | "rollback", () => Promise<StepOutcome>>>;

// A Map satisfies this; the database-backed ledger comes with the RPC wiring.
export type IdempotencyLedger = {
  get(key: string): StepOutcome | undefined;
  set(key: string, outcome: StepOutcome): void;
};

export type EngineDeps = {
  readonly steps: Steps;
  readonly ledger: IdempotencyLedger;
  readonly persist: (record: OperationRecord) => Promise<void>;
};

export type EngineError =
  | {
      readonly _tag: "IllegalTransition";
      readonly from: DeployPhase;
      readonly to: DeployPhase;
      readonly cause: string;
      readonly fix: string;
    }
  | { readonly _tag: "AlreadyEnded"; readonly cause: string; readonly fix: string }
  | { readonly _tag: "RolledBack"; readonly cause: string; readonly fix: string }
  | { readonly _tag: "ManualIntervention"; readonly cause: string; readonly fix: string };

// ok: true only when the deploy completed. A rolled back deploy is ok: false with phase rolled_back.
export type RunResult =
  | { readonly ok: true; readonly phase: "done" }
  | { readonly ok: false; readonly phase: DeployPhase; readonly error: EngineError };

// Each forward step runs in the phase it names. The phase is persisted before the step runs,
// so a crash in between resumes into the same step, which the ledger keeps from repeating.
const FORWARD: ReadonlyArray<{ readonly step: ForwardStep; readonly phase: DeployPhase }> = [
  { step: "scaleNew", phase: "scaling_new" },
  { step: "awaitHealth", phase: "health_wait" },
  { step: "shiftTraffic", phase: "shifting_traffic" },
];

type Progress = { phase: DeployPhase; completed: Array<ForwardStep> };

type Reason = { readonly cause: string; readonly fix: string };

const stepKey = (id: string, step: ForwardStep | "rollback"): string => `${id}:${step}`;

const snapshot = (id: string, progress: Progress): OperationRecord => ({
  id,
  phase: progress.phase,
  completedSteps: [...progress.completed],
});

// Runs the effect once per key. A repeated key returns the stored outcome, failures included,
// so a step that failed is not retried by a resume: the rollback path already took over.
// ponytail: no retry or backoff; add when a transient failure shows up in practice.
export const runOnce = async (
  ledger: IdempotencyLedger,
  key: string,
  effect: () => Promise<StepOutcome>,
): Promise<StepOutcome> => {
  const stored = ledger.get(key);
  if (stored !== undefined) return stored;
  let outcome: StepOutcome;
  try {
    outcome = await effect();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // Promise boundary: the engine is async, so the Effect log runs here. The log names the error class only; the raw text stays in the outcome detail.
    const name = error instanceof Error ? error.name : "non-Error value";
    await Effect.runPromise(
      Effect.logError(
        `deploy step ${key} stopped with an error (${name}); the outcome detail has the text`,
      ),
    );
    outcome = {
      ok: false,
      cause: "the step stopped with an error before it reported an outcome",
      fix: "Check the replicas and the live route for this service, then start a new deploy.",
      detail,
    };
  }
  ledger.set(key, outcome);
  return outcome;
};

const advance = async (
  id: string,
  progress: Progress,
  to: DeployPhase,
  deps: EngineDeps,
): Promise<EngineError | undefined> => {
  if (progress.phase === to) return undefined;
  if (!canTransition(DeployPhaseMachine, progress.phase, to)) {
    return {
      _tag: "IllegalTransition",
      from: progress.phase,
      to,
      cause: `Operation ${id} cannot move from ${progress.phase} to ${to}.`,
      fix: "Check the stored operation record. Phases must follow the DeployPhase machine; a record edited by hand or written by a bug causes this.",
    };
  }
  progress.phase = to;
  await deps.persist(snapshot(id, progress));
  return undefined;
};

const rollBack = async (
  id: string,
  progress: Progress,
  deps: EngineDeps,
  reason: Reason,
): Promise<RunResult> => {
  const entering = await advance(id, progress, "rolling_back", deps);
  if (entering) return { ok: false, phase: progress.phase, error: entering };
  const rolledBack = await runOnce(deps.ledger, stepKey(id, "rollback"), deps.steps.rollback);
  const ended = await advance(id, progress, "rolled_back", deps);
  if (ended) return { ok: false, phase: progress.phase, error: ended };
  if (!rolledBack.ok) {
    return {
      ok: false,
      phase: progress.phase,
      error: {
        _tag: "ManualIntervention",
        cause: `${reason.cause} The rollback also failed: ${rolledBack.cause}`,
        fix: "Check the replicas and the live route on the VMs by hand, fix them, then mark the operation resolved. Do not start another deploy until then.",
      },
    };
  }
  return {
    ok: false,
    phase: progress.phase,
    error: { _tag: "RolledBack", cause: reason.cause, fix: reason.fix },
  };
};

// Continues the operation from its stored record. Given a fresh record in pending, this starts it.
export const resume = async (record: OperationRecord, deps: EngineDeps): Promise<RunResult> => {
  const progress: Progress = { phase: record.phase, completed: [...record.completedSteps] };
  if (progress.phase === "done") return { ok: true, phase: "done" };
  if (progress.phase === "rolled_back") {
    return {
      ok: false,
      phase: progress.phase,
      error: {
        _tag: "AlreadyEnded",
        cause: `Operation ${record.id} already ended as rolled_back.`,
        fix: "Start a new deploy operation for this service.",
      },
    };
  }
  if (progress.phase === "rolling_back") {
    return rollBack(record.id, progress, deps, {
      cause: "The panel restarted while the operation was rolling back.",
      fix: "Check the release status after the rollback ends, then start a new deploy if needed.",
    });
  }

  for (const { step, phase } of FORWARD) {
    if (progress.completed.includes(step)) continue;
    const refusal = await advance(record.id, progress, phase, deps);
    if (refusal) return { ok: false, phase: progress.phase, error: refusal };
    const outcome = await runOnce(deps.ledger, stepKey(record.id, step), deps.steps[step]);
    if (!outcome.ok) {
      return rollBack(record.id, progress, deps, {
        cause: `Step ${step} failed: ${outcome.cause}`,
        fix: outcome.fix,
      });
    }
    progress.completed.push(step);
    await deps.persist(snapshot(record.id, progress));
  }

  const finishing = await advance(record.id, progress, "done", deps);
  if (finishing) return { ok: false, phase: progress.phase, error: finishing };
  return { ok: true, phase: "done" };
};
