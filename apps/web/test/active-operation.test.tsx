import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type * as React from "react";
import { useActiveOperation } from "@/features/services/active-operation";
import type * as Client from "@/rpc/client";

// FR-013: the screen follows the running operation, and a watch is stopped when the running operation changes or the
// screen unmounts. The watch is injected, so no RPC runs here.

afterEach(cleanup);

type Watched = { id: string; onItem: (event: { phase: string }) => void; stopped: boolean };

// Records each watch the hook opens. The hook's open closure names the operation it follows, which a fake panel reads.
const fakeWatch = () => {
  const opened: Watched[] = [];
  const watchOperation = (
    open: (panel: never) => unknown,
    onItem: (event: { phase: string }) => void,
  ) => {
    const record: Watched = { id: "", onItem, stopped: false };
    open({
      "operation.watch": ({ operationId }: { operationId: string }) => {
        record.id = operationId;
        return null;
      },
    } as never);
    opened.push(record);
    return () => {
      record.stopped = true;
    };
  };
  // Invariant: the hook only calls the stop function and the item callback, which this fake provides; the cast is for
  // the generic stream type of the real watch.
  return { opened, watch: watchOperation as unknown as typeof Client.watch };
};

const operation = (id: string, phase: string) => ({ id, kind: "deploy", phase });

test("the screen follows the running operation, stops its watch when another one runs, and stops on unmount @002-web @FR-013", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchOnMount: false } },
  });
  client.setQueryData(["operation.list", "svc1"], [operation("op1", "running")]);
  const fake = fakeWatch();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(() => useActiveOperation("svc1", fake.watch), {
    wrapper,
  });

  const [first] = fake.opened;
  expect(fake.opened.map((watched) => watched.id)).toEqual(["op1"]);
  act(() => first?.onItem({ phase: "scaling_new" }));
  expect(result.current?.phase).toBe("scaling_new");

  // The running operation changes: the old watch is stopped, a new one opens, and the phase op1 reported does not
  // answer for op2.
  act(() => client.setQueryData(["operation.list", "svc1"], [operation("op2", "pending")]));
  // react-query notifies its observers asynchronously, so the switch is awaited.
  await waitFor(() => expect(fake.opened.map((watched) => watched.id)).toEqual(["op1", "op2"]));
  const [, second] = fake.opened;
  expect(first?.stopped).toBe(true);
  expect(second?.stopped).toBe(false);
  expect(result.current).toEqual({ id: "op2", kind: "deploy", phase: "pending" });

  unmount();
  expect(second?.stopped).toBe(true);
});
