// Boot recovery (T060, FR-064, RNF-14). Runs before the agent contacts the panel: the saved desired state
// and the sealed secrets come from local disk, so the replicas come back while the panel is unreachable.
// Each step is reported. A failed step does not stop the other independent step (secrets vs convergence).

import { Effect } from "effect";
import type { ExecLinkService } from "@/net/exec-link";
import type { Action } from "@/reconcile/converge";
import { converge, planConverge } from "@/reconcile/converge";
import type { DesiredStateStore, StoreRefusal } from "@/reconcile/store";
import type { Executor, Refusal, Replica, Result } from "@/reconcile/types";
import { asResult, fail, fixOf, message } from "@/reconcile/types";

// Unseals the saved secrets to their runtime location. Throws when a secret cannot be read; a thrown
// SecretsRestoreError carries the fix the boot step reports.
export type SealedSecrets = { readonly apply: () => Promise<unknown> };

export class SecretsRestoreError extends Error {
  constructor(
    cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = "SecretsRestoreError";
  }
}

// The live step: agent-exec restores the sealed secrets (the secrets.restore query). The values stay on the exec side, which
// redacts them from every refusal it sends back, so agent-net never learns a secret value.
export const sealedSecretsOver = (link: ExecLinkService): SealedSecrets => ({
  // The Promise is the boundary the boot step awaits (SealedSecrets is a Promise port); the Effect runs inside it.
  apply: async () => {
    const restored = await Effect.runPromise(asResult(link.secretsRestore()));
    if (!restored.ok) throw new SecretsRestoreError(restored.error.cause, restored.error.fix);
  },
});

export type BootStep = {
  readonly name: string;
  readonly status: "applied" | "failed" | "not-attempted";
  readonly cause?: string;
  readonly fix?: string;
};

export type BootReport =
  | { readonly kind: "no-saved-state"; readonly secrets: BootStep }
  | {
      readonly kind: "applied";
      readonly version: number;
      readonly steps: ReadonlyArray<BootStep>;
    };

export type BootRefusal = Refusal<"stale">;

const stepName = (action: Action): string =>
  `${action.kind} ${action.replica.id}@${action.replica.image}`;

const stepOf = (action: Action, status: BootStep["status"]): BootStep => ({
  name: stepName(action),
  status,
});

const applySecrets = async (sealed: SealedSecrets): Promise<BootStep> => {
  try {
    await sealed.apply();
    return { name: "sealed-secrets", status: "applied" };
  } catch (error) {
    return {
      name: "sealed-secrets",
      status: "failed",
      cause: message(error),
      fix:
        error instanceof SecretsRestoreError
          ? error.fix
          : "check the sealed secrets are readable by the agent; replicas that need them fail until fixed",
    };
  }
};

// Converge reports the first failure and stops. That is deliberate: a stop must not run after a failed
// start, or the copy it replaces is removed before its replacement runs. The rest of the plan is
// reported as not-attempted.
const convergeSteps = async (
  replicas: ReadonlyArray<Replica>,
  executor: Executor,
): Promise<ReadonlyArray<BootStep>> => {
  let actual: ReadonlyArray<Replica>;
  try {
    actual = await executor.list();
  } catch (error) {
    // The executor's own cause and fix come through (an unreachable exec socket names its path and the service to check).
    return [
      {
        name: "list-running",
        status: "failed",
        cause: message(error),
        fix: fixOf(
          error,
          "check the runtime is reachable; boot recovery retries on the next start",
        ),
      },
    ];
  }
  const plan = planConverge(replicas, actual);
  const result = await converge(replicas, actual, executor);
  if (result.ok) return plan.map((action) => stepOf(action, "applied"));
  const done = result.error.done.length;
  const applied = plan.slice(0, done).map((action) => stepOf(action, "applied"));
  const pending = plan
    .slice(done)
    .map(
      (action, index): BootStep =>
        index === 0
          ? { ...stepOf(action, "failed"), cause: result.error.cause, fix: result.error.fix }
          : stepOf(action, "not-attempted"),
    );
  return [...applied, ...pending];
};

// Applies the saved state. Nothing runs when no state is saved, or when the saved version is older than
// the last applied one (a replayed or rolled-back file). lastAppliedVersion comes from the caller; 0 on a first boot.
export const bootRecovery = async (
  store: DesiredStateStore,
  executor: Executor,
  sealedSecrets: SealedSecrets,
  lastAppliedVersion: number,
): Promise<Result<BootReport, StoreRefusal | BootRefusal>> => {
  // A store that throws is a damaged state, not a reason to skip the rest of boot: the panel link must still start.
  const loaded = await store
    .load()
    .catch(
      (error): Result<never, StoreRefusal> =>
        fail(
          "io",
          `could not load the saved state: ${message(error)}`,
          "check the state directory exists and is readable by the agent; the panel sends a fresh state",
        ),
    );
  if (!loaded.ok) {
    // The sealed secrets do not depend on a desired state: the panel drives replicas through its event log, so no state is saved,
    // and the secret mounts under /run are gone after a reboot. They are restored either way (bug boot-secrets-no-state).
    if (loaded.error.kind === "no-state")
      return {
        ok: true,
        value: { kind: "no-saved-state", secrets: await applySecrets(sealedSecrets) },
      };
    return loaded;
  }
  const desired = loaded.value;
  if (desired.version < lastAppliedVersion)
    return fail(
      "stale",
      `saved state version ${desired.version} is older than the last applied version ${lastAppliedVersion}`,
      "keep the newer applied state; restore the saved state only from a version at or above the last applied one",
    );
  const secrets = await applySecrets(sealedSecrets);
  const replicas = await convergeSteps(desired.replicas, executor);
  return {
    ok: true,
    value: { kind: "applied", version: desired.version, steps: [secrets, ...replicas] },
  };
};
