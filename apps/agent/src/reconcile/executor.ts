// The replica port the reconciler drives (T029, ADR-004, ADR-007). A replica is a Quadlet unit. The actual state (the
// installed units, systemctl) is read by agent-exec and asked for over the exec socket, so a restarted agent sees what
// really runs. agent-net runs no command here: listing is a query, and start/stop are typed service operations.
// The reconciler awaits Promises, so this module is the one Promise boundary of the port (boundary below).

import { Effect } from "effect";
import type { ExecLinkError, ExecLinkService } from "@/net/exec-link";
import type { Executor, Refusal } from "@/reconcile/types";
import { asResult } from "@/reconcile/types";

export type ExecutorRefusal = Refusal<"executor">;

// A refusal becomes an Error that carries its cause and fix, so the boot and sync reports can show them.
export class ExecutorError extends Error {
  constructor(
    cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = "ExecutorError";
  }
}

// The Promise boundary: the Effect runs here, and a refusal is thrown as an ExecutorError.
const boundary = <A>(program: Effect.Effect<A, ExecLinkError>): Promise<A> =>
  Effect.runPromise(asResult(program)).then((result) => {
    if (!result.ok) throw new ExecutorError(result.error.cause, result.error.fix);
    return result.value;
  });

// The live port over the exec socket. Tests give the reconciler a fake one instead.
export const execExecutor = (link: ExecLinkService): Executor => ({
  list: () => boundary(link.replicas()),
  start: (replica) => boundary(link.operation({ op: "service.start", unit: replica.id })),
  stop: (replica) => boundary(link.operation({ op: "service.stop", unit: replica.id })),
});
