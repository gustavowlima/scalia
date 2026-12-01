import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { watch } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

// FR-013: after a reload the screen finds the operation still running on the resource and follows it again,
// instead of starting another one. Returns its current phase, or undefined when nothing is running.
// The watched phase is kept with the operation id it belongs to: a phase seen for one operation never answers for
// another, so when the running operation changes the list's phase is shown until the new watch reports.
// `watchOperation` is the stream opener; a test passes a fake so the cleanup can be exercised without the RPC.
export function useActiveOperation(resourceId: string, watchOperation: typeof watch = watch) {
  const { data } = useQuery(
    rpcQuery(["operation.list", resourceId], (panel) => panel["operation.list"]({ resourceId })),
  );
  const active = data?.find((op) => op.phase !== "done" && op.phase !== "failed");
  const activeId = active?.id;
  const [watched, setWatched] = useState<
    | {
        readonly id: string;
        readonly phase: string;
        readonly phaseTimes: Readonly<Record<string, string>> | undefined;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    if (activeId === undefined) return;
    const stop = watchOperation(
      (panel) => panel["operation.watch"]({ operationId: activeId }),
      (event) => setWatched({ id: activeId, phase: event.phase, phaseTimes: event.phaseTimes }),
    );
    // Clearing here, not only on a new id: an operation that leaves the list and comes back must not answer with the
    // phase it last reported before it left.
    return () => {
      stop();
      setWatched(undefined);
    };
  }, [activeId, watchOperation]);
  if (active === undefined) return undefined;
  const phase = watched?.id === active.id ? watched.phase : active.phase;
  return {
    id: active.id,
    kind: active.kind,
    phase,
    ...(watched?.id === active.id && watched.phaseTimes !== undefined
      ? { phaseTimes: watched.phaseTimes }
      : {}),
  };
}
