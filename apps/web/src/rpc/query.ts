import { QueryClient, queryOptions } from "@tanstack/react-query";
import type { Effect } from "effect";
import { call, type Panel } from "@/rpc/client";
import { isDuplicate } from "@/rpc/errors";

// D-PL-2: TanStack Query caches what the panel answered. The key names the procedure and its payload.
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: 1 } },
});

export const rpcQuery = <A, E>(
  key: ReadonlyArray<unknown>,
  use: (panel: Panel) => Effect.Effect<A, E>,
) => queryOptions({ queryKey: key, queryFn: () => call(use) });

// A mutation the panel already applied (DuplicateRequest) is not an error: refetch and show what is there.
// `invalidates` is a list of query keys, each refetched after the call (one key per entry).
export const rpcMutation =
  <I, A, E>(
    use: (panel: Panel, input: I) => Effect.Effect<A, E>,
    invalidates: ReadonlyArray<ReadonlyArray<unknown>> = [],
  ) =>
  async (input: I): Promise<A | undefined> => {
    try {
      return await call((panel) => use(panel, input));
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      return undefined;
    } finally {
      await Promise.all(invalidates.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }
  };
